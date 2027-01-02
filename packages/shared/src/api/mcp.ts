import { z } from "zod";
import { MCP_TOOL_NAMES } from "../constants.js";

/**
 * M10 本机 MCP 管理/试测 HTTP 接口契约（契约 07 §2.2，仅 LocalOwner 回环可调）：
 * - `GET  /api/mcp/connection-info`：返回复制即可用（内嵌真实 Bearer 令牌）的 stdio 与
 *   Streamable HTTP 配置 + 开放域/概念计数 + 7 工具清单；`token_masked` 仅作脱敏展示。
 * - `POST /api/mcp/token/rotate`：重置本机随机 Bearer 令牌。
 * - `POST /api/mcp/check-answerable`：设置页单行试测框直调，与 MCP 工具 `check_answerable`
 *   共用同一确定性三态函数（`≤ 200ms`、0 Token）。
 * 铁律：本响应是运行时 API 载荷（设置页一键复制依赖明文令牌），严禁落任何入库真身文件，
 * 严禁写日志；三个路径常量见 `constants.ts#API_PATHS`（声明即必挂，routes-audit 强制）。
 */

// --- POST /api/mcp/check-answerable 与 MCP 工具 check_answerable 共用载荷 ---

/** 可答性预检请求体：MCP 工具输入与 HTTP 请求体共用同一 Schema（单一真身，零漂移）。 */
export const CheckAnswerableRequestSchema = z.strictObject({
  question: z
    .string()
    .trim()
    .min(1, "问题不能为空")
    .describe(
      "整句自然语言问话。covered 仅表示命中概念名，不代表库中有答案；请勿把本工具当作检索用。",
    ),
});
export type CheckAnswerableRequest = z.infer<typeof CheckAnswerableRequestSchema>;

/** 三态可答性结论（AC-R10-02）：covered 已覆盖 / partial 部分覆盖（带缺口）/ uncovered 未覆盖。 */
export const CheckAnswerableStatusSchema = z.enum(["covered", "partial", "uncovered"]);
export type CheckAnswerableStatus = z.infer<typeof CheckAnswerableStatusSchema>;

/** 命中的已确认授权概念（仅 id + 名称，供试测框高亮与 MCP 客户端进一步 get_concept）。 */
export const CheckAnswerableMatchedConceptSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
});
export type CheckAnswerableMatchedConcept = z.infer<typeof CheckAnswerableMatchedConceptSchema>;

/**
 * 可答性预检响应（契约 07 §2.2 / AC-R10-02；`v1.3` 门禁列收口为 `mcp_accessible`）：
 * `matched_concepts` 只含已通过读侧门禁（active + certified + valid + mcp_accessible，
 * 即全部所属域均在 `access_policy.mcp_exposure.allowed_domain_ids` 内且非默认域）的概念；
 * `missing_terms` 为未命中的关键词；`suggestions` 为确定性生成的澄清建议（uncovered/partial 时非空）。
 */
export const CheckAnswerableResponseSchema = z.strictObject({
  status: CheckAnswerableStatusSchema,
  matched_concepts: z.array(CheckAnswerableMatchedConceptSchema),
  missing_terms: z.array(z.string().min(1)),
  suggestions: z.array(z.string().min(1)),
});
export type CheckAnswerableResponse = z.infer<typeof CheckAnswerableResponseSchema>;

// --- GET /api/mcp/connection-info 与 POST /api/mcp/token/rotate 响应 ---

/**
 * stdio 复制即可用配置（契约 07 §2.3 双传输之一，Server 实测形态）：`command` 为本机
 * node 可执行绝对路径；`args = [<tsx CLI 绝对路径>, <apps/server/src/mcp-stdio.ts 绝对路径>]`
 * （经 tsx 直跑 TS 入口，不经 PATH/CWD 假设，spawn 环境无关）；`env.CHEESES_MCP_BEARER_TOKEN`
 * 内嵌真实 Bearer 令牌（Server 另随附 `CHEESES_LIBRARY_DIR` 指向笔记库根）。本响应是
 * 运行时载荷，绝不入库真身文件与日志；stdio 入口绑定 `AuthContext = AIConsumer`（ADR-050/053）。
 */
export const McpStdioConfigSchema = z.strictObject({
  type: z.literal("stdio"),
  command: z.string().min(1),
  args: z.array(z.string().min(1)),
  env: z.record(z.string().min(1), z.string()),
});
export type McpStdioConfig = z.infer<typeof McpStdioConfigSchema>;

/**
 * Streamable HTTP 复制即可用配置：`url` 指向回环 `http://127.0.0.1:<port>/mcp`；
 * `headers.Authorization` 内嵌真实 Bearer 令牌（缺失/错误 401 严拒不降级）。
 */
export const McpHttpConfigSchema = z.strictObject({
  type: z.literal("streamable_http"),
  url: z.string().min(1),
  headers: z.record(z.string().min(1), z.string()),
});
export type McpHttpConfig = z.infer<typeof McpHttpConfigSchema>;

/**
 * 连接信息响应（契约 07 §2.2 返回摘要逐字段对齐）：`stdio_config / http_config` 必须
 * 内嵌真实 Bearer 令牌保证「复制即可用」；`token_masked` 仅用于设置页脱敏展示
 * （`maskBearerToken` 形态）。
 *
 * `tools` 结构化去重（P2-3 自裁：选「去重 refine」而非 `z.tuple`）：`.length(7)` +
 * `Set` 去重 refine 结构性保证「恰 `MCP_TOOL_NAMES.length` 项且互不相同、全部在白名单内」。
 * 取舍说明：zod 4.6 的 `z.tuple` 参数重载要求硬编码 7 个字面量 Schema（会复制
 * `constants.ts#MCP_TOOL_NAMES` 造成双声明漂移风险），refine 方案保持与常量单源派生；
 * 不约束产出顺序（顺序仅展示语义，Server 侧按 `[...MCP_TOOL_NAMES]` 白名单序产出）。
 */
export const McpConnectionInfoResponseSchema = z.strictObject({
  token_masked: z.string().min(1),
  stdio_config: McpStdioConfigSchema,
  http_config: McpHttpConfigSchema,
  authorized_domains_count: z.number().int().min(0),
  authorized_concepts_count: z.number().int().min(0),
  tools: z
    .array(z.enum(MCP_TOOL_NAMES))
    .length(MCP_TOOL_NAMES.length)
    .refine((tools) => new Set(tools).size === tools.length, {
      message: `tools 必须为 ${MCP_TOOL_NAMES.length} 个互不相同的只读工具白名单成员`,
    }),
});
export type McpConnectionInfoResponse = z.infer<typeof McpConnectionInfoResponseSchema>;

/**
 * 令牌重置响应（自裁：**复用 connection-info 完整形态**）——重置后旧令牌立即失效，
 * 设置页需要一次性拿到 `token_masked` 与两份内嵌新令牌的复制用配置并刷新 UI，
 * 拆成只含 token 的薄形态会逼 Web 端二次回查 connection-info，违背「复制即可用」。
 * Schema 唯一真身即 `McpConnectionInfoResponseSchema`（`POST /api/mcp/token/rotate`
 * 响应经同一 Schema 校验，避免双声明漂移，也不设第二个导出名防 knip 重复导出告警）。
 * `POST /api/mcp/token/rotate` 请求体恒为空（契约 07 §2.1 同款「无载荷写动作」）。
 */
export type McpTokenRotateResponse = McpConnectionInfoResponse;

// --- v2.0 M18 多命名令牌管理（契约 07 §4.2 / R19 / AC-R19-01，仅 Owner） ---
// `GET/POST /api/mcp/tokens` 与 `DELETE /api/mcp/tokens/:id`：多命名 Bearer 令牌的
// 列表 / 签发 / 单独吊销。有效域 = `mcp_exposure.allowed_domain_ids ∩ token.scoped_domain_ids`；
// 旧 `POST /api/mcp/token/rotate` 与 `GET /api/mcp/connection-info` 保留（stdio 未显式
// 配置多令牌时向下兼容读旧本机令牌）。铁律同上：明文令牌只在创建响应出现一次，
// 严禁入库真身文件、严禁写日志；列表响应只含脱敏元数据。

/** 令牌状态：`revoked` 由存储层 `revoked_at` 非空派生（零冗余状态列）。 */
export const McpTokenStatusSchema = z.enum(["active", "revoked"]);
export type McpTokenStatus = z.infer<typeof McpTokenStatusSchema>;

/**
 * 命名令牌脱敏元数据（列表项）：绝不含明文令牌或令牌哈希。`last_used_at` 为 null
 * 表示签发后尚未被任何 MCP 客户端使用；`expires_at` 为 null/缺省表示永不过期。
 */
export const McpTokenInfoSchema = z.strictObject({
  token_id: z.string().min(1),
  name: z.string().min(1),
  scoped_domain_ids: z.array(z.string().min(1)),
  status: McpTokenStatusSchema,
  created_at: z.string().min(1),
  last_used_at: z.string().min(1).nullable().optional(),
  expires_at: z.string().min(1).nullable().optional(),
});
export type McpTokenInfo = z.infer<typeof McpTokenInfoSchema>;

/** `GET /api/mcp/tokens` 响应：仅脱敏元数据列表（含已吊销项，供设置页展示与审计）。 */
export const McpTokenListResponseSchema = z.strictObject({
  tokens: z.array(McpTokenInfoSchema),
});
export type McpTokenListResponse = z.infer<typeof McpTokenListResponseSchema>;

const ISO_8601_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/**
 * `POST /api/mcp/tokens` 请求体：命名 + 开放知识域子集 + 可选过期时间。
 * v3.16（AC-R10-20 / ADR-136）：允许 `scoped_domain_ids: []` 签发纯目录原段访问令牌
 * （严格 0 个知识域授权，概念读门 fail-closed 返 0 概念，仅生效已开放目录原段）；
 * `expires_at` 为未来 ISO-8601 UTC 字符串或 `null`（缺省/null 表示永不过期）。
 */
export const McpTokenCreateRequestSchema = z.strictObject({
  name: z.string().trim().min(1, "令牌名称不能为空").max(60, "令牌名称最长 60 字"),
  scoped_domain_ids: z.array(z.string().min(1)),
  expires_at: z
    .string()
    .regex(ISO_8601_UTC_RE, "过期时间须为 ISO-8601 UTC 格式（例如 2026-12-31T23:59:59.000Z）")
    .refine((val) => !Number.isNaN(Date.parse(val)) && Date.parse(val) > Date.now(), {
      message: "过期时间必须晚于当前时间",
    })
    .nullable()
    .optional(),
});
export type McpTokenCreateRequest = z.infer<typeof McpTokenCreateRequestSchema>;

/**
 * `POST /api/mcp/tokens` 响应：`token` 为一次性明文 Bearer 令牌（仅此一次返回，服务端
 * 只存 sha256 哈希）；`info` 为脱敏元数据；`stdio_config / http_config` 复用既有
 * connection-info 双传输形态并为该令牌定制（内嵌本次明文令牌，复制即可用）。
 */
export const McpTokenCreatedResponseSchema = z.strictObject({
  token: z.string().min(1),
  info: McpTokenInfoSchema,
  stdio_config: McpStdioConfigSchema,
  http_config: McpHttpConfigSchema,
});
export type McpTokenCreatedResponse = z.infer<typeof McpTokenCreatedResponseSchema>;

/** `DELETE /api/mcp/tokens/:id` 响应：单独吊销成功（不影响其他令牌）。 */
export const McpTokenRevokeResponseSchema = z.strictObject({
  revoked: z.literal(true),
});
export type McpTokenRevokeResponse = z.infer<typeof McpTokenRevokeResponseSchema>;
