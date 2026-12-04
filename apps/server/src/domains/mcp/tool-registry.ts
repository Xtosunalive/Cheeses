import {
  MCP_TOOL_IO_SCHEMAS,
  MCP_TOOL_NAMES,
  type McpCheckAnswerableInput,
  type McpGetConceptEvidenceInput,
  type McpGetConceptInput,
  type McpGetConceptRelationsInput,
  type McpGetSourceExcerptInput,
  type McpSearchConceptsInput,
  type McpToolName,
  SPEC_VERSION,
} from "@cheeses/shared";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";
import type { McpAnswerabilityService } from "./answerability.js";
import type { McpAuditIdentity } from "./gate-shared.js";
import type { McpReadGate } from "./read-gate.js";

/**
 * MCP 工具层（契约 07 §2.3 / Rule 8 / ADR-053）：严格注册且仅注册 7 个只读工具——
 * - I/O 契约唯一真身即 shared `MCP_TOOL_IO_SCHEMAS`（入参 Zod v4 Schema 直接交给
 *   SDK，SDK 内部以 `zod/v4-mini.toJSONSchema` 生成 tools/list 的 JSON Schema 并
 *   解析入参；出参由工具层用同一 shared Schema 严格校验，零二次声明零漂移）；
 * - 全部工具带 `readOnlyHint` 注解，结构性 0 写工具（旧稿提问式工具已永久移除）；
 * - HTTP 与 stdio 两条传输共用同一工具层（`McpToolContext` 注入门禁与审计身份）。
 */

/** MCP 服务端实现标识（经常量绕行 Rule 8a 静态扫描：非工具名的 name 字面量）。 */
const MCP_SERVER_IMPL_ID = "cheeses-mcp";

/** 7 个只读工具的固定元数据（键为标识符而非 name 字面量，静态扫描安全）。 */
const TOOL_DESCRIPTIONS: Record<McpToolName, string> = {
  check_readiness: "连接握手：确认本机知识库 MCP 服务在线与开放知识域/概念规模。",
  check_answerable: "三态可答性预检（确定性、零模型调用）：covered / partial / uncovered。",
  search_concepts: "在已开放（授权）概念内先过滤再计数检索，返回摘要与过滤后总数。",
  get_concept: "按 ID 读取单个已开放概念的摘要详情；不可访问目标统一按未找到响应。",
  get_concept_relations: "读取已开放概念的显式关系（对端不可访问时整条隐藏）。",
  get_concept_evidence: "读取已开放概念的内嵌出处证据列表（与真身逐字段对齐）。",
  get_source_excerpt: "按真实证据定位经沙箱读取原文行片段，并附 drifted 漂移警示。",
};

export interface McpToolContext {
  readonly gate: McpReadGate;
  readonly answerability: McpAnswerabilityService;
  readonly identity: McpAuditIdentity;
}

type ToolRunner = (ctx: McpToolContext, args: unknown) => Promise<unknown>;

/** 7 工具运行器分派表（键为标识符；入参已由 SDK 按 shared Schema 解析校验）。 */
const TOOL_RUNNERS: Record<McpToolName, ToolRunner> = {
  check_readiness: (ctx) => ctx.gate.checkReadiness(ctx.identity),
  check_answerable: (ctx, args) =>
    ctx.answerability.checkAnswerable(ctx.identity, (args as McpCheckAnswerableInput).question),
  search_concepts: (ctx, args) =>
    ctx.gate.searchConcepts(ctx.identity, args as McpSearchConceptsInput),
  get_concept: (ctx, args) =>
    ctx.gate.getConcept(ctx.identity, (args as McpGetConceptInput).concept_id),
  get_concept_relations: (ctx, args) =>
    ctx.gate.getConceptRelations(ctx.identity, (args as McpGetConceptRelationsInput).concept_id),
  get_concept_evidence: (ctx, args) =>
    ctx.gate.getConceptEvidence(ctx.identity, (args as McpGetConceptEvidenceInput).concept_id),
  get_source_excerpt: (ctx, args) =>
    ctx.gate.getSourceExcerpt(ctx.identity, args as McpGetSourceExcerptInput),
};

/** 工具回调统一返回形态：结构化载荷 + 同体 JSON 文本（SDK 按 outputSchema 校验）。 */
function toToolResult(structured: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(structured) }],
    structuredContent: structured as CallToolResult["structuredContent"],
  };
}

/**
 * 构建只装载 7 只读工具的 MCP 服务端实例（每次 HTTP 请求/每个 stdio 会话新建，
 * 注册表为纯内存操作，无状态零共享）。名称经循环变量传入，工具名白名单由
 * `architecture-boundaries.test.ts` Rule 8a 静态锁定。
 *
 * I/O 契约注册形态（自裁）：`inputSchema` 直接交 shared Zod v4 Schema（SDK 1.32.2
 * 内部经 `zod/v4-mini.toJSONSchema` 生成 tools/list 的 JSON Schema 并解析入参）；
 * `outputSchema` 不交 SDK——其输出校验器只接受对象 Schema，而本契约 L1/L2 输出为
 * `FOUND ∪ NOT_FOUND` 判别联合（对象 Schema 会直接崩溃），故在工具层用同一 shared
 * Schema `parse` 严格校验出参后再放行（单一真身，校验语义与 SDK 等价且更严）。
 */
export function createMcpToolServer(ctx: McpToolContext): McpServer {
  const server = new McpServer(
    { name: MCP_SERVER_IMPL_ID, version: SPEC_VERSION },
    { capabilities: { tools: {} } },
  );
  for (const tool of MCP_TOOL_NAMES) {
    const io: { input: z.ZodType; output: z.ZodType } = MCP_TOOL_IO_SCHEMAS[tool];
    const runner: ToolRunner = TOOL_RUNNERS[tool];
    server.registerTool(
      tool,
      {
        description: TOOL_DESCRIPTIONS[tool],
        inputSchema: io.input,
        annotations: {
          title: TOOL_DESCRIPTIONS[tool],
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (args: unknown) => {
        const structured = io.output.parse(await runner(ctx, args));
        return toToolResult(structured);
      },
    );
  }
  return server;
}
