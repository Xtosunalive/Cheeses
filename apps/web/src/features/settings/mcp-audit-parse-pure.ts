import type { AuditLogItem } from "@cheeses/shared";

export type McpAuditVisualStatus = "ok" | "blocked" | "error";

export interface ParsedMcpAuditRow {
  readonly id: number;
  readonly operation: string;
  readonly operationLabel: string;
  readonly tokenLabel: string;
  readonly status: McpAuditVisualStatus;
  readonly statusLabel: string;
  readonly summaryText: string;
  readonly durationLabel: string;
  readonly createdAt: string;
}

const MCP_OPERATION_LABELS: Record<string, string> = {
  check_readiness: "连接探测",
  check_answerable: "概念命中测试",
  search_concepts: "概念检索",
  get_concept: "概念详情",
  get_concept_relations: "概念关系",
  get_concept_evidence: "来源证据",
  get_source_excerpt: "原文摘录",
  search_passages: "片段检索",
  get_passage_context: "片段上下文",
  search_memory: "证据记忆检索",
  http_gate_origin: "来源拦截",
  http_gate_auth: "令牌拦截",
};

const TOKEN_PREFIX_PATTERN = /^token=([^；;\s]+)\s*[；;]?\s*/;

const AUDIT_ENUM_NORMALIZATIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/状态=exact_and_semantic/g, "精准+语义"],
  [/状态=exact/g, "精准"],
  [/状态=degraded/g, "已降级"],
  [/降级=embedding_not_configured/g, "原因：未配置向量模型"],
  [/降级=embedding_not_enabled/g, "原因：向量索引未启用"],
  [/降级=embedding_endpoint_unreachable/g, "原因：向量服务不可达"],
  [/降级=embedding_endpoint_timeout/g, "原因：向量服务超时"],
  [/降级=embedding_endpoint_error/g, "原因：向量服务异常"],
  [/降级=embedding_pii_blocked/g, "原因：隐私拦截"],
];

function normalizeAuditSummaryText(raw: string): string {
  let text = raw;
  for (const [pattern, replacement] of AUDIT_ENUM_NORMALIZATIONS) {
    text = text.replace(pattern, replacement);
  }
  return text;
}

/**
 * 纯函数解析 `GET /api/audit/logs?category=mcp_query` 返回单条记录（v3.11 W3 / ADR-134）：
 * - 提取 `token=<id>` 脱敏归因标签并剥离重复前缀；
 * - 归一 `status` 为 `ok | blocked | error` 与中文状态词；
 * - 对历史英文枚举审计摘要做兜底中文归一，零原文、零明文令牌、零内部枚举码透出。
 */
export function parseMcpAuditRow(item: AuditLogItem): ParsedMcpAuditRow {
  const rawSummary = (item.summary ?? "").trim();
  const match = TOKEN_PREFIX_PATTERN.exec(rawSummary);
  const tokenLabel = match?.[1] ? match[1] : item.provider === "mcp_stdio" ? "stdio" : "未归因";
  const stripped = match ? rawSummary.slice(match[0].length).trim() : rawSummary;
  const summaryText = stripped ? normalizeAuditSummaryText(stripped) : "—";

  let status: McpAuditVisualStatus = "error";
  let statusLabel = "失败";
  if (item.status === "ok" || item.status === "success") {
    status = "ok";
    statusLabel = "成功";
  } else if (item.status === "blocked") {
    status = "blocked";
    statusLabel = "已拦截";
  }

  const durationMs = item.duration_ms;
  const durationLabel =
    typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0
      ? `${Math.round(durationMs)} ms`
      : "—";

  return {
    id: item.id,
    operation: item.operation,
    operationLabel: MCP_OPERATION_LABELS[item.operation] ?? item.operation,
    tokenLabel,
    status,
    statusLabel,
    summaryText,
    durationLabel,
    createdAt: item.created_at,
  };
}
