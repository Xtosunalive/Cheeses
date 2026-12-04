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
  const insert = db.prepare(
    "INSERT INTO pending_concepts (pending_key, origin, name, normalized_name, evidence_json, discovered_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const now = new Date().toISOString();
  for (const item of items) {
    const row = pendingRowValues(item, now);
    insert.run(
      row.pendingKey,
      row.origin,
      row.name,
      row.normalizedName,
      row.evidenceJson,
      row.discoveredAt,
    );
  }
}

export function upsertPendingOp(db: Database.Database, item: PendingConcept): void {
  const row = pendingRowValues(item, new Date().toISOString());
  db.prepare(
    "INSERT OR REPLACE INTO pending_concepts (pending_key, origin, name, normalized_name, evidence_json, discovered_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(
    row.pendingKey,
    row.origin,
    row.name,
    row.normalizedName,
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
  const inserted = db
    .prepare(
      "INSERT INTO ai_audit_logs (category, operation, actor, provider, request_model, response_model, input_tokens, output_tokens, finish_reason, status, ref_ids_json, detail_summary, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
  return { id, ...entry, created_at: createdAt };
}

export function listRecentAuditLogsOp(
  db: Database.Database,
  limit: number,
  onCorrupt: (reason: string) => void,
): AiAuditLog[] {
  try {
    const rows = db
      .prepare(
        "SELECT id, category, operation, actor, provider, request_model, response_model, input_tokens, output_tokens, finish_reason, status, ref_ids_json, detail_summary, duration_ms, created_at FROM ai_audit_logs ORDER BY created_at DESC, id DESC LIMIT ?",
      )
      .all(limit) as Array<Record<string, unknown>>;
    const entries: AiAuditLog[] = [];
    let corruptFound = false;
    for (const row of rows) {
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
        "SELECT run_id, idempotency_key, task_type, status, scope_doc_ids_json, doc_hashes_json, pii_redacted_count, pii_skipped_count, filtered_hallucination_count, error_message, started_at, finished_at FROM ai_runs ORDER BY started_at DESC, run_id DESC LIMIT ?",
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
