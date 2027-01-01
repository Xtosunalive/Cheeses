import {
  MCP_PASSAGE_EXCERPT_SOFT_MAX,
  MCP_PASSAGE_EXCERPT_SOFT_MIN,
  MCP_TOOL_NOT_FOUND_MESSAGE,
  isCertifiedValidConcept,
} from "@cheeses/shared";
import type { McpConceptSummary, McpToolNotFound } from "@cheeses/shared";
import { getCorrelationContext, newCorrelationId } from "../../core/correlation-context.js";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import type { ReadModelStore, RuntimeConcept, RuntimeRelation } from "../../core/read-model.js";

/**
 * MCP 读侧门禁共享件（拆分自 read-gate.ts，保持单文件 ≤400 行红线）：
 * 统一未找到形态、审计身份/写入器、门禁谓词、规范化与分词纯函数、摘要投影映射。
 * （M18 / ADR-094：摘录改读确认时落盘的 evidence.excerpt 快照，本域零文件读取。）
 */

/** 统一「未找到」响应体（shared 唯一真身，越权与不存在逐字节同形，含 correlation_id）。 */
export function buildMcpNotFoundResult(): McpToolNotFound {
  return {
    status: "NOT_FOUND",
    message: MCP_TOOL_NOT_FOUND_MESSAGE,
    correlation_id: resolveMcpCorrelationId(),
  };
}

export function resolveMcpCorrelationId(): string {
  return getCorrelationContext()?.correlationId ?? newCorrelationId();
}

/** 审计查询摘要脱敏截断：剥离控制字符/换行/引号并限长，防日志注入与长文本落库。 */
export function sanitizeAuditQuerySnippet(raw: string, maxLen = 32): string {
  const cleaned = raw
    .replace(/[\r\n\t"\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxLen) {
    return cleaned;
  }
  return `${cleaned.slice(0, maxLen)}…`;
}

/** MCP 消费端来源（审计 provider 字段唯一取值域）。 */
export type McpProvider = "mcp_stdio" | "mcp_http";

/** 本次工具调用的审计身份（stdio 绑定 AIConsumer；HTTP 试测框绑定 LocalOwner）。 */
export interface McpAuditIdentity {
  readonly provider: McpProvider;
  readonly actor: "AIConsumer" | "LocalOwner";
  readonly token_id?: string;
}

/**
 * MCP 审计写入器（契约 06 §5.2 ai_audit_logs）：读侧门禁、可答性与网关门共用——
 * 仅记引用 ID 与脱敏摘要，绝不写原文正文与令牌，写入后按保留天数触发过期清理。
 */
export class McpAuditWriter {
  private readonly store: ReadModelStore;
  private readonly resolveRetentionDays: () => number;

  constructor(store: ReadModelStore, resolveRetentionDays: () => number) {
    this.store = store;
    this.resolveRetentionDays = resolveRetentionDays;
  }

  write(
    identity: McpAuditIdentity,
    operation: string,
    startedAt: number,
    status: "ok" | "blocked" | "error",
    refIds: readonly string[],
    detailSummary: string,
  ): void {
    const tokenTag = `token=${identity.token_id ?? "default"}`;
    const taggedSummary = detailSummary.includes("token=")
      ? detailSummary
      : `${tokenTag}；${detailSummary}`;
    this.store.appendAiAuditLog(
      {
        category: "mcp_query",
        operation,
        actor: identity.actor,
        provider: identity.provider,
        request_model: "",
        response_model: "",
        input_tokens: null,
        output_tokens: null,
        finish_reason: "",
        status,
        ref_ids: [...refIds],
        detail_summary: taggedSummary,
        duration_ms: Math.max(0, Date.now() - startedAt),
      },
      this.resolveRetentionDays(),
    );
  }
}

/** 读侧门禁唯一谓词（契约 06 §5.4：active + certified + valid + MCP 开放域，v1.3 `mcp_accessible`）。 */
export function passesReadGate(record: RuntimeConcept): boolean {
  const concept = record.concept;
  return (
    concept.lifecycle === "active" &&
    isCertifiedValidConcept(concept) &&
    (record.mcp_accessible ?? 0) === 1
  );
}

/** 证据来源文档主动排除/失效判定（未登记/卸载/黑名单/ignore_paths 一律拒绝）。 */
export function isEvidenceSourceExcluded(
  store: ReadModelStore,
  evidence: { readonly document_id: string; readonly relative_path: string },
): boolean {
  const registeredDoc = store.getDocumentById(evidence.document_id);
  const ignorePaths = store.getOntology().ignore_paths;
  return (
    !registeredDoc ||
    registeredDoc.document.mount_status !== "mounted" ||
    registeredDoc.document.excluded_by_blacklist ||
    isBlacklistedRelPath(registeredDoc.document.relative_path, ignorePaths) ||
    isBlacklistedRelPath(evidence.relative_path, ignorePaths)
  );
}

/** 边仅保留已确认显式关系（active + certified）。 */
export function isActiveCertifiedEdge(relation: RuntimeRelation): boolean {
  return relation.lifecycle === "active" && relation.certification === "certified";
}

export function peerIdOf(relation: RuntimeRelation, conceptId: string): string {
  return relation.source_id === conceptId ? relation.target_id : relation.source_id;
}

/** 规范化文本（与 shared normalizeTerm 同一形态：去空白 + 小写 + NFKC）。 */
export function normalizeText(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase().normalize("NFKC");
}

/** 确定性分词：按非字母/数字切分（Unicode 感知），规范化后去空。 */
export function splitSearchTerms(raw: string): string[] {
  return raw
    .split(/[^\p{L}\p{N}]+/u)
    .map((term) => normalizeText(term))
    .filter((term) => term.length > 0);
}

export function toRelationSummary(
  relation: RuntimeRelation,
  conceptId: string,
  resolvePeerName: (peerId: string) => string,
) {
  const peerId = peerIdOf(relation, conceptId);
  return {
    id: relation.id,
    relation_type: relation.relation_type,
    direction: (relation.source_id === conceptId ? "outgoing" : "incoming") as
      | "outgoing"
      | "incoming",
    peer_id: peerId,
    peer_name: resolvePeerName(peerId),
    rationale: relation.rationale,
  };
}

export function latestScannedAt(store: ReadModelStore): string | null {
  let latest: string | null = null;
  for (const runtimeDoc of store.documentsById.values()) {
    const scannedAt = runtimeDoc.document.last_scanned_at;
    if (scannedAt && (latest === null || scannedAt > latest)) {
      latest = scannedAt;
    }
  }
  return latest;
}

/** MCP 概念摘要投影（仅非敏感正文面：无域归属、无权限字段、无 note_path 语义）。 */
export function toConceptSummary(record: RuntimeConcept): McpConceptSummary {
  const concept = record.concept;
  return {
    id: concept.id,
    name: concept.name,
    aliases: [...concept.aliases],
    summary: concept.summary,
    key_points: [...concept.key_points],
    tags: [...concept.tags],
    properties: { ...concept.properties },
    evidence_count: concept.evidence.length,
    ontology_version: concept.ontology_version,
  };
}

const NATURAL_BOUNDARIES = ["\n", "。", "！", "？", ". ", "! ", "? "] as const;

/** MCP 原段/证据摘录 400–600 字自然句界软截断（`search_passages` 与 `search_memory` 共用）。 */
export function truncatePassageExcerpt(text: string): { text: string; truncated: boolean } {
  if (text.length <= MCP_PASSAGE_EXCERPT_SOFT_MAX) {
    return { text, truncated: false };
  }
  let cutAt = -1;
  for (const marker of NATURAL_BOUNDARIES) {
    const idx = text.lastIndexOf(marker, MCP_PASSAGE_EXCERPT_SOFT_MAX - 1);
    if (idx >= MCP_PASSAGE_EXCERPT_SOFT_MIN) {
      const candidateEnd = marker === "\n" ? idx : idx + 1;
      if (candidateEnd > cutAt) {
        cutAt = candidateEnd;
      }
    }
  }
  const base = (
    cutAt > 0 ? text.slice(0, cutAt) : text.slice(0, MCP_PASSAGE_EXCERPT_SOFT_MAX)
  ).trimEnd();
  return {
    text: `${base.length > 0 ? base : text.slice(0, MCP_PASSAGE_EXCERPT_SOFT_MAX)}...`,
    truncated: true,
  };
}
