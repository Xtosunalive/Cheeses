import { type AiRun, AiRunSchema, type AiRunStatus } from "@cheeses/shared";
import type Database from "better-sqlite3";
import { parseJsonStringArray, parseJsonStringRecord } from "./json-helpers.js";

/**
 * `.cheeses/index.sqlite` v1.0 `ai_runs` 写入与增量水位原语（契约 06 §5.2/§5.3；
 * 从 sqlite-proposal-ops 拆出保持单文件 ≤400 行）。行 ↔ 契约形态映射集中于此，
 * 坏行抛错由调用方按需重建（与既有 corrupt 检测同纪律）。
 */

export function insertAiRunOp(db: Database.Database, run: NewAiRunRow): void {
  db.prepare(
    "INSERT INTO ai_runs (run_id, idempotency_key, task_type, status, scope_doc_ids_json, doc_hashes_json, pii_redacted_count, pii_skipped_count, filtered_hallucination_count, error_message, job_id, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    run.run_id,
    run.idempotency_key,
    run.task_type,
    run.status,
    JSON.stringify(run.scope_doc_ids),
    JSON.stringify(run.doc_hashes),
    run.pii_redacted_count,
    run.pii_skipped_count,
    run.filtered_hallucination_count,
    run.error_message,
    run.job_id ?? null,
    run.started_at,
    run.finished_at,
  );
}

export interface NewAiRunRow {
  readonly run_id: string;
  readonly idempotency_key: string;
  readonly task_type: string;
  readonly status: AiRunStatus;
  readonly scope_doc_ids: readonly string[];
  readonly doc_hashes: Readonly<Record<string, string>>;
  readonly pii_redacted_count: number;
  readonly pii_skipped_count: number;
  readonly filtered_hallucination_count: number;
  readonly error_message: string | null;
  readonly job_id?: string | null;
  readonly started_at: string;
  readonly finished_at: string | null;
}

/** `updateAiRunStatus` 增量补丁形状（read-model.ts 接口的内联签名与其结构等价）。 */
export type AiRunStatusPatch = {
  readonly status: AiRunStatus;
  readonly scopeDocIds?: readonly string[];
  readonly docHashes?: Readonly<Record<string, string>>;
  readonly piiRedactedCount?: number;
  readonly piiSkippedCount?: number;
  readonly filteredHallucinationCount?: number;
  readonly errorMessage?: string | null;
  readonly finishedAt?: string | null;
};

export function updateAiRunStatusOp(
  db: Database.Database,
  runId: string,
  patch: AiRunStatusPatch,
): void {
  const current = getAiRunOp(db, runId);
  if (!current) {
    return;
  }
  db.prepare(
    "UPDATE ai_runs SET status = ?, scope_doc_ids_json = ?, doc_hashes_json = ?, pii_redacted_count = ?, pii_skipped_count = ?, filtered_hallucination_count = ?, error_message = ?, finished_at = ? WHERE run_id = ?",
  ).run(
    patch.status,
    JSON.stringify(patch.scopeDocIds ?? current.scope_doc_ids),
    JSON.stringify(patch.docHashes ?? current.doc_hashes),
    patch.piiRedactedCount ?? current.pii_redacted_count,
    patch.piiSkippedCount ?? current.pii_skipped_count,
    patch.filteredHallucinationCount ?? current.filtered_hallucination_count,
    patch.errorMessage !== undefined ? patch.errorMessage : current.error_message,
    patch.finishedAt !== undefined ? patch.finishedAt : current.finished_at,
    runId,
  );
}

function getAiRunOp(db: Database.Database, runId: string): AiRun | null {
  const row = db
    .prepare(
      "SELECT run_id, idempotency_key, task_type, status, scope_doc_ids_json, doc_hashes_json, pii_redacted_count, pii_skipped_count, filtered_hallucination_count, error_message, job_id, started_at, finished_at FROM ai_runs WHERE run_id = ?",
    )
    .get(runId) as Record<string, unknown> | undefined;
  return row ? parseAiRunRow(row) : null;
}

/** 最近一次有效水位 discovery 运行（含 completed 与 skipped_pii，支撑 ADR-083 三态水位判定）。 */
export function getLatestCompletedRunOp(db: Database.Database, taskType: string): AiRun | null {
  const row = db
    .prepare(
      "SELECT run_id, idempotency_key, task_type, status, scope_doc_ids_json, doc_hashes_json, pii_redacted_count, pii_skipped_count, filtered_hallucination_count, error_message, job_id, started_at, finished_at FROM ai_runs WHERE task_type = ? AND status IN ('completed', 'skipped_pii') ORDER BY started_at DESC, rowid DESC LIMIT 1",
    )
    .get(taskType) as Record<string, unknown> | undefined;
  return row ? parseAiRunRow(row) : null;
}

function parseAiRunRow(row: Record<string, unknown>): AiRun {
  const parsed = AiRunSchema.safeParse({
    run_id: row.run_id,
    idempotency_key: row.idempotency_key,
    task_type: row.task_type,
    status: row.status,
    scope_doc_ids: parseJsonStringArray(row.scope_doc_ids_json, "ai_runs.scope_doc_ids"),
    doc_hashes: parseJsonStringRecord(row.doc_hashes_json, "ai_runs.doc_hashes"),
    pii_redacted_count: row.pii_redacted_count,
    pii_skipped_count: row.pii_skipped_count,
    filtered_hallucination_count: row.filtered_hallucination_count,
    error_message: row.error_message ?? null,
    job_id: row.job_id ?? null,
    started_at: row.started_at,
    finished_at: row.finished_at ?? null,
  });
  if (!parsed.success) {
    throw new Error("ai_runs 行 schema 非法（needs_rebuild 交由读通道检测）");
  }
  return parsed.data;
}

/**
 * v3.7 W3：启动清扫把遗留 running 的证据整理作业原子标 failed/interrupted
 * （幂等键前缀 evidence-organize-；绝不自动续跑，重启不偷跑）。返回中断条数。
 */
export function markEvidenceRunsInterruptedOp(db: Database.Database): number {
  const now = new Date().toISOString();
  const result = db
    .prepare(
      "UPDATE ai_runs SET status = 'failed', error_message = '启动中断，遗留运行已停止；请用「单次明确补跑」重试', finished_at = ? WHERE idempotency_key LIKE 'evidence-organize-%' AND status = 'running'",
    )
    .run(now);
  return result.changes;
}
