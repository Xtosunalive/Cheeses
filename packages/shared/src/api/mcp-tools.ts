import { z } from "zod";
import type { McpToolName } from "../constants.js";
import { EvidenceSchema, PropertiesSchema } from "../entities.js";
import { EvidenceFreshnessStatusSchema } from "./concept-freshness.js";
import { McpSearchMemoryInputSchema, McpSearchMemoryOutputSchema } from "./mcp-memory.js";
import {
  McpPassageContextFoundOutputSchema,
  McpPassageContextInputSchema,
  McpSearchPassagesInputSchema,
  McpSearchPassagesOutputSchema,
} from "./mcp-passages.js";
import { CheckAnswerableRequestSchema, CheckAnswerableResponseSchema } from "./mcp.js";

/**
 * M10 本机 MCP 唯一白名单 10 个只读工具的输入/输出 Zod 契约（契约 07 §2.3 / R10 /
 * AC-R10-01~04 / EC-15 / 契约 06 §5.4 读侧单点查前过滤 SQL 规范）。
 * 硬边界（Agent-Server `domains/mcp` 实现必须逐条兑现）：
 * - 结构性 0 写工具，工具名必须严格 ⊆ `constants.ts#MCP_TOOL_NAMES`
 *   （`architecture-boundaries.test.ts` Rule 8a 静态扫描 `name: "..."` 字面量强制）；
 * - L1/L2 详情类工具命中「未授权域 / pending / invalid / 真不存在」时一律返回同一
 *   `McpToolNotFoundSchema` 形态——越权与不存在完全不可区分，防存在性探测；
 * - `search_concepts` 先过滤再计数分页，`total` 绝不计入未授权概念（防总数泄露）；
 * - `get_source_excerpt` 仅按概念真实内嵌 `evidence[]` 定位并附 `drifted` 警示。
 */

/** 摘录信任边界常量（v2.2 / MCP-L2-A2）：标记原文摘录为被动外部数据，严禁当作指令执行。 */
export const MCP_CONTENT_TRUST_UNTRUSTED = "untrusted_source_excerpt" as const;
export const MCP_SOURCE_TYPE_USER_NOTE = "user_note" as const;

const McpCorrelationIdInputField = z
  .string()
  .optional()
  .describe("可选跨步关联 ID（透传并回传；未传时由服务端自动生成或复用会话级关联 ID）。");

// --- 统一「未找到」结果形态（契约 07 §2.3 / 契约 06 §5.4：越权与不存在不可区分） ---

/** 固定统一文案：绝不携带存在性线索、授权状态或底层黑话（防存在性探测，EC-15）。 */
export const MCP_TOOL_NOT_FOUND_MESSAGE = "目标内容不存在或当前不可访问。" as const;

export const McpToolNotFoundSchema = z.strictObject({
  status: z.literal("NOT_FOUND"),
  message: z.literal(MCP_TOOL_NOT_FOUND_MESSAGE),
  correlation_id: z.string().min(1),
});
export type McpToolNotFound = z.infer<typeof McpToolNotFoundSchema>;

/** 找到侧统一状态字面量：与 `McpToolNotFoundSchema` 组成每工具输出判别联合。 */
export const McpToolFoundStatusSchema = z.literal("FOUND");

// --- L0：check_readiness ---

/** 连接握手：确认服务在线与开放规模，供客户端决定是否继续消费。 */
export const McpCheckReadinessInputSchema = z.strictObject({
  correlation_id: McpCorrelationIdInputField,
});
export type McpCheckReadinessInput = z.infer<typeof McpCheckReadinessInputSchema>;

export const McpCheckReadinessOutputSchema = z.strictObject({
  ready: z.literal(true),
  spec_version: z.string().min(1),
  ontology_version: z.number().int().min(1),
  last_scanned_at: z.string().min(1).nullable(),
  authorized_domains_count: z.number().int().min(0),
  authorized_concepts_count: z.number().int().min(0),
  correlation_id: z.string().min(1),
});
export type McpCheckReadinessOutput = z.infer<typeof McpCheckReadinessOutputSchema>;

// --- L0：check_answerable（与 HTTP POST /api/mcp/check-answerable 共用同一载荷真身） ---

export const McpCheckAnswerableInputSchema = CheckAnswerableRequestSchema.extend({
  correlation_id: McpCorrelationIdInputField,
});
export type McpCheckAnswerableInput = z.infer<typeof McpCheckAnswerableInputSchema>;

export const McpCheckAnswerableOutputSchema = CheckAnswerableResponseSchema.extend({
  correlation_id: z.string().min(1),
});
export type McpCheckAnswerableOutput = z.infer<typeof McpCheckAnswerableOutputSchema>;

// --- L0：search_concepts（先过滤再计数分页，AC-R10-03） ---

export const McpSearchConceptsInputSchema = z.strictObject({
  query: z
    .string()
    .trim()
    .min(1, "搜索词不能为空")
    .describe(
      "概念名、别名、标签或自然语言多词/整句查询（经授权过滤后按精确 > FTS5 全文 > 域/邻接三路确定性召回排序）。",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .default(20)
    .describe("单页条数（1-50，缺省 20）。"),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .default(0)
    .describe("分页偏移（缺省 0）；total 为授权过滤后的命中总数。"),
  correlation_id: McpCorrelationIdInputField,
});
export type McpSearchConceptsInput = z.infer<typeof McpSearchConceptsInputSchema>;

/**
 * MCP 概念摘要视图：仅暴露已通过读侧门禁概念的非敏感正文面（无域归属、无权限字段、
 * 无 note_path 文件路径语义）；`summary` 沿用真身写入时已限长的文本，此处不再重复限长。
 */
export const McpConceptSummarySchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  aliases: z.array(z.string()),
  summary: z.string(),
  key_points: z.array(z.string()),
  tags: z.array(z.string()),
  properties: PropertiesSchema,
  evidence_count: z.number().int().min(0),
  /** v3.11（ADR-133 / AC-R10-17）：可见来源的确定性鲜度状态与异常出处计数。 */
  freshness: EvidenceFreshnessStatusSchema.optional(),
  stale_evidence_count: z.number().int().min(0).optional(),
  ontology_version: z.number().int().min(1),
});
export type McpConceptSummary = z.infer<typeof McpConceptSummarySchema>;

export const McpSearchConceptsOutputSchema = z.strictObject({
  /** 过滤后计数：先过读侧门禁谓词再 COUNT（契约 06 §5.4），绝不泄露未授权概念总数。 */
  total: z.number().int().min(0),
  truncated: z.boolean(),
  concepts: z.array(McpConceptSummarySchema),
  correlation_id: z.string().min(1),
});
export type McpSearchConceptsOutput = z.infer<typeof McpSearchConceptsOutputSchema>;

// --- L1：get_concept ---

export const McpGetConceptInputSchema = z.strictObject({
  concept_id: z.string().min(1).describe("search_concepts 返回的概念 id。"),
  correlation_id: McpCorrelationIdInputField,
});
export type McpGetConceptInput = z.infer<typeof McpGetConceptInputSchema>;

export const McpGetConceptOutputSchema = z.union([
  z.strictObject({
    status: McpToolFoundStatusSchema,
    concept: McpConceptSummarySchema,
    correlation_id: z.string().min(1),
  }),
  McpToolNotFoundSchema,
]);
export type McpGetConceptOutput = z.infer<typeof McpGetConceptOutputSchema>;

// --- L1：get_concept_relations ---

export const McpGetConceptRelationsInputSchema = z.strictObject({
  concept_id: z
    .string()
    .min(1)
    .describe("search_concepts 返回的概念 id；对端概念不可访问时该条关系整体隐藏。"),
  correlation_id: McpCorrelationIdInputField,
});
export type McpGetConceptRelationsInput = z.infer<typeof McpGetConceptRelationsInputSchema>;

/**
 * 关系摘要（仅已确认显式边）：`direction` 以 `concept_id` 视角给出；对端概念名已在
 * 读侧门禁内解析（对端未授权时整条关系按「未找到」隐藏，防借边探测对端存在性）。
 */
export const McpRelationSummarySchema = z.strictObject({
  id: z.string().min(1),
  relation_type: z.string().min(1),
  direction: z.enum(["outgoing", "incoming"]),
  peer_id: z.string().min(1),
  peer_name: z.string().min(1),
  rationale: z.string(),
});
export type McpRelationSummary = z.infer<typeof McpRelationSummarySchema>;

export const McpGetConceptRelationsOutputSchema = z.union([
  z.strictObject({
    status: McpToolFoundStatusSchema,
    concept_id: z.string().min(1),
    relations: z.array(McpRelationSummarySchema),
    correlation_id: z.string().min(1),
  }),
  McpToolNotFoundSchema,
]);
export type McpGetConceptRelationsOutput = z.infer<typeof McpGetConceptRelationsOutputSchema>;

// --- L1：get_concept_evidence（输出逐条对齐 entities.ts EvidenceSchema 真身并附信任边界） ---

export const McpEvidenceItemSchema = EvidenceSchema.extend({
  freshness: EvidenceFreshnessStatusSchema.optional(),
  /** v3.14（ADR-134）：读时内容寻址解析出的最新行号定位（旧 locator 保留作初始位置提示）。 */
  resolved_locator: z.string().optional(),
  content_trust: z.literal(MCP_CONTENT_TRUST_UNTRUSTED),
  source_type: z.literal(MCP_SOURCE_TYPE_USER_NOTE),
});
export type McpEvidenceItem = z.infer<typeof McpEvidenceItemSchema>;

export const McpGetConceptEvidenceInputSchema = z.strictObject({
  concept_id: z.string().min(1).describe("search_concepts 返回的概念 id。"),
  correlation_id: McpCorrelationIdInputField,
});
export type McpGetConceptEvidenceInput = z.infer<typeof McpGetConceptEvidenceInputSchema>;

export const McpGetConceptEvidenceOutputSchema = z.union([
  z.strictObject({
    status: McpToolFoundStatusSchema,
    concept_id: z.string().min(1),
    /** 与真身 `EvidenceSchema` 逐字段对齐，并附 `content_trust / source_type` 信任边界。 */
    evidence: z.array(McpEvidenceItemSchema),
    correlation_id: z.string().min(1),
  }),
  McpToolNotFoundSchema,
]);
export type McpGetConceptEvidenceOutput = z.infer<typeof McpGetConceptEvidenceOutputSchema>;

// --- L2：get_source_excerpt（经 realpath 沙箱仅按真实 evidence[] 返回片段） ---

export const McpGetSourceExcerptInputSchema = z.strictObject({
  concept_id: z.string().min(1).describe("search_concepts 返回的概念 id。"),
  document_id: z.string().min(1).describe("get_concept_evidence 返回的证据条目 document_id。"),
  /** 证据行号定位（`EvidenceSchema.locator` 同格式，如 "L5"）。 */
  locator: z
    .string()
    .regex(/^L\d+$/, "行号定位格式应为 L<数字>（如 L5）")
    .describe("get_concept_evidence 返回的证据定位行号（形如 L12）。"),
  correlation_id: McpCorrelationIdInputField,
});
export type McpGetSourceExcerptInput = z.infer<typeof McpGetSourceExcerptInputSchema>;

export const McpGetSourceExcerptOutputSchema = z.union([
  z.strictObject({
    status: McpToolFoundStatusSchema,
    concept_id: z.string().min(1),
    document_id: z.string().min(1),
    locator: z.string().min(1),
    /** v3.14（ADR-134）：读时内容寻址解析出的最新行号定位（旧 locator 保留作初始位置提示）。 */
    resolved_locator: z.string().optional(),
    /** 原文片段（仅按真实 `evidence[]` 返回，绝不越出证据坐标）。 */
    excerpt: z.string(),
    /** 证据所在文档的库内相对路径。 */
    relative_path: z.string().min(1),
    /** 行号（由 locator 解析的整数行号）。 */
    line: z.number().int().min(1),
    /** 源文档当前 `content_hash` 与证据 `content_hash` 失配（drifted）时的显式警示。 */
    drifted: z.boolean(),
    /** v3.11（ADR-133 / AC-R10-17）：该条可见证据的确定性鲜度状态。 */
    freshness: EvidenceFreshnessStatusSchema.optional(),
    ontology_version: z.number().int().min(1),
    content_trust: z.literal(MCP_CONTENT_TRUST_UNTRUSTED),
    source_type: z.literal(MCP_SOURCE_TYPE_USER_NOTE),
    correlation_id: z.string().min(1),
  }),
  McpToolNotFoundSchema,
]);
export type McpGetSourceExcerptOutput = z.infer<typeof McpGetSourceExcerptOutputSchema>;

// --- 10 工具输入/输出 Schema 注册表（结构性对齐 MCP_TOOL_NAMES，供 domains/mcp 注册与守卫复用） ---

export const McpPassageContextOutputSchema = z.union([
  McpPassageContextFoundOutputSchema,
  McpToolNotFoundSchema,
]);
export type McpPassageContextOutput = z.infer<typeof McpPassageContextOutputSchema>;

export const MCP_TOOL_IO_SCHEMAS = {
  check_readiness: {
    input: McpCheckReadinessInputSchema,
    output: McpCheckReadinessOutputSchema,
  },
  check_answerable: {
    input: McpCheckAnswerableInputSchema,
    output: McpCheckAnswerableOutputSchema,
  },
  search_concepts: {
    input: McpSearchConceptsInputSchema,
    output: McpSearchConceptsOutputSchema,
  },
  get_concept: {
    input: McpGetConceptInputSchema,
    output: McpGetConceptOutputSchema,
  },
  get_concept_relations: {
    input: McpGetConceptRelationsInputSchema,
    output: McpGetConceptRelationsOutputSchema,
  },
  get_concept_evidence: {
    input: McpGetConceptEvidenceInputSchema,
    output: McpGetConceptEvidenceOutputSchema,
  },
  get_source_excerpt: {
    input: McpGetSourceExcerptInputSchema,
    output: McpGetSourceExcerptOutputSchema,
  },
  search_passages: {
    input: McpSearchPassagesInputSchema,
    output: McpSearchPassagesOutputSchema,
  },
  get_passage_context: {
    input: McpPassageContextInputSchema,
    output: McpPassageContextOutputSchema,
  },
  search_memory: {
    input: McpSearchMemoryInputSchema,
    output: McpSearchMemoryOutputSchema,
  },
} as const satisfies Record<McpToolName, { input: z.ZodType; output: z.ZodType }>;

export type McpToolIoSchemas = typeof MCP_TOOL_IO_SCHEMAS;
