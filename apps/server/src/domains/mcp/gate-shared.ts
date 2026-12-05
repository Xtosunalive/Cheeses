import fs from "node:fs";
import { MCP_TOOL_NOT_FOUND_MESSAGE } from "@cheeses/shared";
import type { McpConceptSummary } from "@cheeses/shared";
import type { ReadModelStore, RuntimeConcept, RuntimeRelation } from "../../core/read-model.js";

/**
 * MCP 读侧门禁共享件（拆分自 read-gate.ts，保持单文件 ≤400 行红线）：
 * 统一未找到形态、审计身份/写入器、门禁谓词、规范化与分词纯函数、摘要投影映射。
 */

/** 统一「未找到」响应体（shared 唯一真身，越权与不存在逐字节同形）。 */
export const MCP_NOT_FOUND_RESULT = {
  status: "NOT_FOUND",
  message: MCP_TOOL_NOT_FOUND_MESSAGE,
} as const;

/** MCP 消费端来源（审计 provider 字段唯一取值域）。 */
export type McpProvider = "mcp_stdio" | "mcp_http";

/** 本次工具调用的审计身份（stdio 绑定 AIConsumer；HTTP 试测框绑定 LocalOwner）。 */
export interface McpAuditIdentity {
  readonly provider: McpProvider;
  readonly actor: "AIConsumer" | "LocalOwner";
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
        detail_summary: detailSummary,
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
    concept.certification === "certified" &&
    concept.format_status === "valid" &&
    (record.mcp_accessible ?? 0) === 1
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
  };
}

/** 读取文件指定行（1-based；越界或不可读返回 null，绝不抛出）。 */
export function readLineAt(absolutePath: string, line: number): string | null {
  let raw: string;
  try {
    raw = fs.readFileSync(absolutePath, "utf8");
  } catch {
    return null;
  }
  const target = raw.split(/\r?\n/)[line - 1];
  return target === undefined ? null : target;
}
