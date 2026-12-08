import {
  type AiAuditLog,
  AiAuditLogSchema,
  type AiRun,
  AiRunSchema,
  type NewAiAuditLog,
  type PendingConcept,
  type SyncLogEntry,
  SyncLogEntrySchema,
} from "@cheeses/shared";
import type Database from "better-sqlite3";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { getCorrelationContext } from "./correlation-context.js";
import {
  PRUNE_EXPIRED_AUDIT_SQL,
  PRUNE_SUPERSEDED_LLM_PENDING_SQL,
  PRUNE_WIKILINK_PENDING_SQL,
} from "./sqlite-ai-schema.js";
import { pendingRowValues } from "./sqlite-rows.js";
import { SYNC_LOGS_RETENTION, syncLogsTable } from "./sqlite-schema.js";

/**
 * `.cheeses/index.sqlite` v1.0 AI 提案与审计查询/写入原语（从 `sqlite-engine.ts` 拆出，
 * 保持核心引擎 ≤ 400 行；契约 06 §5.2/§5.3）。
 */

function safeParseJsonArray(raw: unknown): string[] {
  if (typeof raw !== "string" || raw.length === 0) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function safeParseJsonObject(raw: unknown): Record<string, string> {
  if (typeof raw !== "string" || raw.length === 0) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string") {
        out[key] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function replacePendingAllOp(db: Database.Database, items: readonly PendingConcept[]): void {
  db.prepare(PRUNE_WIKILINK_PENDING_SQL).run();
  // INSERT OR IGNORE：若同名 pending_key 已被保留的 llm_discovery 或 manual_selection 占用，
  // 重扫双链时不抛 UNIQUE 约束冲突且不覆盖已有富草稿/手动暂存行。
  const insert = db.prepare(
    "INSERT OR IGNORE INTO pending_concepts (pending_key, origin, run_id, name, normalized_name, draft_summary, draft_key_points_json, draft_properties_json, owner_user_id, evidence_json, discovered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const now = new Date().toISOString();
  for (const item of items) {
    const row = pendingRowValues(item, now);
    insert.run(
      row.pendingKey,
      row.origin,
      row.runId,
      row.name,
      row.normalizedName,
      row.draftSummary,
      row.draftKeyPointsJson,
      row.draftPropertiesJson,
      row.ownerUserId,
      row.evidenceJson,
      row.discoveredAt,
    );
  }
}

export function upsertPendingOp(db: Database.Database, item: PendingConcept): void {
  const row = pendingRowValues(item, new Date().toISOString());
  db.prepare(
    "INSERT OR REPLACE INTO pending_concepts (pending_key, origin, run_id, name, normalized_name, draft_summary, draft_key_points_json, draft_properties_json, owner_user_id, evidence_json, discovered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    row.pendingKey,
    row.origin,
    row.runId,
    row.name,
    row.normalizedName,
    row.draftSummary,
    row.draftKeyPointsJson,
    row.draftPropertiesJson,
    row.ownerUserId,
    row.evidenceJson,
    row.discoveredAt,
  );
}

export function pruneSupersededLlmPendingsOp(
  db: Database.Database,
  certifiedNormalizedNames: ReadonlySet<string>,
  rejectedConceptNormalizedNames: ReadonlySet<string>,
): number {
  const result = db
    .prepare(PRUNE_SUPERSEDED_LLM_PENDING_SQL)
    .run(
      JSON.stringify([...certifiedNormalizedNames]),
      JSON.stringify([...rejectedConceptNormalizedNames]),
    );
  return Number(result.changes);
}

export function pruneExpiredAuditLogsOp(db: Database.Database, retentionDays: number): number {
  const result = db.prepare(PRUNE_EXPIRED_AUDIT_SQL).run(retentionDays);
  return Number(result.changes);
}

export function appendAiAuditLogOp(
  db: Database.Database,
  entry: NewAiAuditLog,
  retentionDays?: number,
): AiAuditLog {
  const createdAt = new Date().toISOString();
  // v2.1 M19（契约 07 §2.5）：显式传入优先，否则回退当前关联上下文（后台任务继承触发源）。
  const correlationId = entry.correlation_id || getCorrelationContext()?.correlationId || "";
  const inserted = db
    .prepare(
      "INSERT INTO ai_audit_logs (category, operation, actor, provider, request_model, response_model, input_tokens, output_tokens, finish_reason, correlation_id, status, ref_ids_json, detail_summary, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      entry.category,
      entry.operation,
      entry.actor,
      entry.provider,
      entry.request_model,
      entry.response_model,
      entry.input_tokens,
      entry.output_tokens,
      entry.finish_reason,
      correlationId,
      entry.status,
      JSON.stringify(entry.ref_ids),
      entry.detail_summary,
      entry.duration_ms,
      createdAt,
    );
  if (retentionDays !== undefined) {
    pruneExpiredAuditLogsOp(db, retentionDays);
  }
  const id = Number(inserted.lastInsertRowid);
  return { id, ...entry, correlation_id: correlationId, created_at: createdAt };
}

export function listRecentAuditLogsOp(
  db: Database.Database,
  limit: number,
  onCorrupt: (reason: string) => void,
  correlationId?: string,
): AiAuditLog[] {
  try {
    const rows = db
      .prepare(
        "SELECT id, category, operation, actor, provider, request_model, response_model, input_tokens, output_tokens, finish_reason, correlation_id, status, ref_ids_json, detail_summary, duration_ms, created_at FROM ai_audit_logs ORDER BY created_at DESC, id DESC LIMIT ?",
      )
      .all(limit) as Array<Record<string, unknown>>;
    const entries: AiAuditLog[] = [];
    let corruptFound = false;
    for (const row of rows) {
      if (correlationId !== undefined && row.correlation_id !== correlationId) {
        continue;
      }
      const { ref_ids_json: _refIdsJson, ...rest } = row;
      const parsed = AiAuditLogSchema.safeParse({
        ...rest,
        ref_ids: safeParseJsonArray(row.ref_ids_json),
      });
      if (parsed.success) {
        entries.push(parsed.data);
      } else {
        corruptFound = true;
      }
    }
    if (corruptFound) onCorrupt("ai_audit_logs 存在 schema 非法坏行");
    return entries;
  } catch (err) {
    onCorrupt(err instanceof Error ? err.message : String(err));
    return [];
  }
}

export function appendSyncLogOp(
  db: Database.Database,
  ddb: BetterSQLite3Database,
  entry: Omit<SyncLogEntry, "id">,
): SyncLogEntry {
  const inserted = ddb
    .insert(syncLogsTable)
    .values({
      trigger: entry.trigger,
      startedAt: entry.started_at,
      durationMs: entry.duration_ms,
      status: entry.status,
      summary: entry.summary,
    })
    .returning({ id: syncLogsTable.id })
    .get();
  db.prepare(
    "DELETE FROM sync_logs WHERE id NOT IN (SELECT id FROM sync_logs ORDER BY started_at DESC, id DESC LIMIT ?)",
  ).run(SYNC_LOGS_RETENTION);
  return { id: inserted.id, ...entry };
}

export function listRecentSyncLogsOp(
  db: Database.Database,
  limit: number,
  onCorrupt: (reason: string) => void,
): SyncLogEntry[] {
  try {
    const rows = db
      .prepare(
        "SELECT id, trigger, started_at, duration_ms, status, summary FROM sync_logs ORDER BY started_at DESC, id DESC LIMIT ?",
      )
      .all(limit) as Array<Record<string, unknown>>;
    const entries: SyncLogEntry[] = [];
    let corruptFound = false;
    for (const row of rows) {
      const parsed = SyncLogEntrySchema.safeParse(row);
      if (parsed.success) entries.push(parsed.data);
      else corruptFound = true;
    }
    if (corruptFound) onCorrupt("sync_logs 存在 schema 非法坏行");
    return entries;
  } catch (err) {
    onCorrupt(err instanceof Error ? err.message : String(err));
    return [];
  }
}

export function listRecentAiRunsOp(
  db: Database.Database,
  limit: number,
  onCorrupt: (reason: string) => void,
): AiRun[] {
  try {
    const rows = db
      .prepare(
        "SELECT run_id, idempotency_key, task_type, status, scope_doc_ids_json, doc_hashes_json, pii_redacted_count, pii_skipped_count, filtered_hallucination_count, error_message, started_at, finished_at FROM ai_runs ORDER BY started_at DESC, rowid DESC LIMIT ?",
      )
      .all(limit) as Array<Record<string, unknown>>;
    const entries: AiRun[] = [];
    let corruptFound = false;
    for (const row of rows) {
      const { scope_doc_ids_json, doc_hashes_json, ...rest } = row;
      const parsed = AiRunSchema.safeParse({
        ...rest,
        scope_doc_ids: safeParseJsonArray(scope_doc_ids_json),
        doc_hashes: safeParseJsonObject(doc_hashes_json),
      });
      if (parsed.success) {
        entries.push(parsed.data);
      } else {
        corruptFound = true;
      }
    }
    if (corruptFound) onCorrupt("ai_runs 存在 schema 非法坏行");
    return entries;
  } catch (err) {
    onCorrupt(err instanceof Error ? err.message : String(err));
    return [];
  }
}

/** 读取已持久化的文档 PII 系统标记，确保关闭检测或重启重建时保留既有标记（ADR-056）。 */
export function readDocumentPiiMarksOp(
  db: Database.Database,
): Map<string, { readonly pii_tagged: boolean; readonly pii_hit_summary: string }> {
  const out = new Map<string, { readonly pii_tagged: boolean; readonly pii_hit_summary: string }>();
  try {
    const rows = db
      .prepare("SELECT id, pii_tagged, pii_hit_summary FROM documents WHERE pii_tagged = 1")
      .all() as Array<{ id: unknown; pii_tagged: unknown; pii_hit_summary: unknown }>;
    for (const row of rows) {
      if (typeof row.id === "string" && row.id.length > 0 && Number(row.pii_tagged) === 1) {
        out.set(row.id, {
          pii_tagged: true,
          pii_hit_summary: typeof row.pii_hit_summary === "string" ? row.pii_hit_summary : "",
        });
      }
    }
  } catch (err) {
    // 仅首次建表或老库缺列初始化态允许返回空映射；I/O 错、锁冲突或坏库必须 fail-closed 抛错，
    // 绝不静默丢弃已持久化 PII 标记导致云端出域放行（v2.1.4）。
    const message = err instanceof Error ? err.message : String(err);
    if (/no such (table|column):/i.test(message)) {
      return out;
    }
    throw err;
  }
  return out;
}
