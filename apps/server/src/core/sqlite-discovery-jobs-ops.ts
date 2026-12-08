import {
  type DiscoveryChunkCacheEntry,
  DiscoveryChunkCacheEntrySchema,
  type DiscoveryChunkCacheKey,
  type DiscoveryJob,
  type DiscoveryJobDocError,
  type DiscoveryJobPhase,
  DiscoveryJobSchema,
  type DiscoveryJobStatus,
} from "@cheeses/shared";
import type Database from "better-sqlite3";

/**
 * `.cheeses/index.sqlite` v3.0 M22 异步批量发现作业与块级派生缓存原语（`VAL-16` / 契约 06 §一）：
 * - `discovery_jobs` 是运行态与进度的唯一状态真值（终态回写 `ai_runs` 并以 `job_id` 关联）；
 * - `discovery_chunk_cache` 主键 `(doc_hash, chunk_index, model_id, prompt_ver)`；
 * - 启动遗留 `running` 作业由 `markRunningJobsInterrupted` 原子置 `interrupted`（绝不自动续跑）。
 */

export interface DiscoveryJobPatch {
  readonly run_id?: string | null;
  readonly status?: DiscoveryJobStatus;
  readonly phase?: DiscoveryJobPhase;
  readonly total_docs?: number;
  readonly committed_docs?: number;
  readonly failed_docs?: number;
  readonly cached_chunks?: number;
  readonly total_chunks?: number;
  readonly pending_concepts_added?: number;
  readonly clusters_added?: number;
  readonly pending_relations_added?: number;
  readonly pii_redacted_count?: number;
  readonly pii_skipped_count?: number;
  readonly filtered_hallucination_count?: number;
  readonly incomplete_batches?: number;
  readonly doc_errors?: readonly DiscoveryJobDocError[];
  readonly error_message?: string | null;
  readonly updated_at?: string;
  readonly finished_at?: string | null;
}

const JOB_SELECT_COLUMNS =
  "job_id, run_id, scope, document_id, status, phase, total_docs, committed_docs, failed_docs, cached_chunks, total_chunks, pending_concepts_added, clusters_added, pending_relations_added, pii_redacted_count, pii_skipped_count, filtered_hallucination_count, incomplete_batches, doc_errors_json, error_message, started_at, updated_at, finished_at";

function parseDocErrorsJson(raw: unknown): DiscoveryJobDocError[] {
  if (typeof raw !== "string" || raw.trim() === "") return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as DiscoveryJobDocError[]) : [];
  } catch {
    return [];
  }
}

function parseJobRow(row: Record<string, unknown>): DiscoveryJob {
  const parsed = DiscoveryJobSchema.safeParse({
    job_id: row.job_id,
    run_id: row.run_id ?? null,
    scope: row.scope,
    document_id: row.document_id ?? null,
    status: row.status,
    phase: row.phase,
    total_docs: row.total_docs,
    committed_docs: row.committed_docs,
    failed_docs: row.failed_docs,
    cached_chunks: row.cached_chunks,
    total_chunks: row.total_chunks,
    pending_concepts_added: row.pending_concepts_added,
    clusters_added: row.clusters_added,
    pending_relations_added: row.pending_relations_added,
    pii_redacted_count: row.pii_redacted_count,
    pii_skipped_count: row.pii_skipped_count,
    filtered_hallucination_count: row.filtered_hallucination_count,
    incomplete_batches: row.incomplete_batches,
    doc_errors: parseDocErrorsJson(row.doc_errors_json),
    error_message: row.error_message ?? null,
    started_at: row.started_at,
    updated_at: row.updated_at,
    finished_at: row.finished_at ?? null,
  });
  if (!parsed.success) {
    throw new Error("discovery_jobs 行 schema 非法");
  }
  return parsed.data;
}

export class SqliteDiscoveryJobEngine {
  private readonly getDb: () => Database.Database;

  constructor(getDb: () => Database.Database) {
    this.getDb = getDb;
  }

  insertJob = (job: DiscoveryJob): void => {
    this.getDb()
      .prepare(
        `INSERT INTO discovery_jobs (${JOB_SELECT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        job.job_id,
        job.run_id,
        job.scope,
        job.document_id,
        job.status,
        job.phase,
        job.total_docs,
        job.committed_docs,
        job.failed_docs,
        job.cached_chunks,
        job.total_chunks,
        job.pending_concepts_added,
        job.clusters_added,
        job.pending_relations_added,
        job.pii_redacted_count,
        job.pii_skipped_count,
        job.filtered_hallucination_count,
        job.incomplete_batches,
        JSON.stringify(job.doc_errors),
        job.error_message,
        job.started_at,
        job.updated_at,
        job.finished_at,
      );
  };

  getJob = (jobId: string): DiscoveryJob | null => {
    const row = this.getDb()
      .prepare(`SELECT ${JOB_SELECT_COLUMNS} FROM discovery_jobs WHERE job_id = ?`)
      .get(jobId) as Record<string, unknown> | undefined;
    return row ? parseJobRow(row) : null;
  };

  getActiveJob = (): DiscoveryJob | null => {
    const row = this.getDb()
      .prepare(
        `SELECT ${JOB_SELECT_COLUMNS} FROM discovery_jobs WHERE status = 'running' ORDER BY started_at DESC, rowid DESC LIMIT 1`,
      )
      .get() as Record<string, unknown> | undefined;
    return row ? parseJobRow(row) : null;
  };

  getLatestJob = (): DiscoveryJob | null => {
    const row = this.getDb()
      .prepare(
        `SELECT ${JOB_SELECT_COLUMNS} FROM discovery_jobs ORDER BY started_at DESC, rowid DESC LIMIT 1`,
      )
      .get() as Record<string, unknown> | undefined;
    return row ? parseJobRow(row) : null;
  };

  listRecentJobs = (limit = 20): DiscoveryJob[] => {
    const rows = this.getDb()
      .prepare(
        `SELECT ${JOB_SELECT_COLUMNS} FROM discovery_jobs ORDER BY started_at DESC, rowid DESC LIMIT ?`,
      )
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map(parseJobRow);
  };

  updateJob = (jobId: string, patch: DiscoveryJobPatch): DiscoveryJob | null => {
    const current = this.getJob(jobId);
    if (!current) return null;
    const next: DiscoveryJob = {
      ...current,
      run_id: patch.run_id !== undefined ? patch.run_id : current.run_id,
      status: patch.status ?? current.status,
      phase: patch.phase ?? current.phase,
      total_docs: patch.total_docs ?? current.total_docs,
      committed_docs: patch.committed_docs ?? current.committed_docs,
      failed_docs: patch.failed_docs ?? current.failed_docs,
      cached_chunks: patch.cached_chunks ?? current.cached_chunks,
      total_chunks: patch.total_chunks ?? current.total_chunks,
      pending_concepts_added: patch.pending_concepts_added ?? current.pending_concepts_added,
      clusters_added: patch.clusters_added ?? current.clusters_added,
      pending_relations_added: patch.pending_relations_added ?? current.pending_relations_added,
      pii_redacted_count: patch.pii_redacted_count ?? current.pii_redacted_count,
      pii_skipped_count: patch.pii_skipped_count ?? current.pii_skipped_count,
      filtered_hallucination_count:
        patch.filtered_hallucination_count ?? current.filtered_hallucination_count,
      incomplete_batches: patch.incomplete_batches ?? current.incomplete_batches,
      doc_errors: patch.doc_errors ? [...patch.doc_errors] : current.doc_errors,
      error_message:
        patch.error_message !== undefined ? patch.error_message : current.error_message,
      updated_at: patch.updated_at ?? new Date().toISOString(),
      finished_at: patch.finished_at !== undefined ? patch.finished_at : current.finished_at,
    };
    this.getDb()
      .prepare(
        "UPDATE discovery_jobs SET run_id = ?, status = ?, phase = ?, total_docs = ?, committed_docs = ?, failed_docs = ?, cached_chunks = ?, total_chunks = ?, pending_concepts_added = ?, clusters_added = ?, pending_relations_added = ?, pii_redacted_count = ?, pii_skipped_count = ?, filtered_hallucination_count = ?, incomplete_batches = ?, doc_errors_json = ?, error_message = ?, updated_at = ?, finished_at = ? WHERE job_id = ?",
      )
      .run(
        next.run_id,
        next.status,
        next.phase,
        next.total_docs,
        next.committed_docs,
        next.failed_docs,
        next.cached_chunks,
        next.total_chunks,
        next.pending_concepts_added,
        next.clusters_added,
        next.pending_relations_added,
        next.pii_redacted_count,
        next.pii_skipped_count,
        next.filtered_hallucination_count,
        next.incomplete_batches,
        JSON.stringify(next.doc_errors),
        next.error_message,
        next.updated_at,
        next.finished_at,
        jobId,
      );
    return next;
  };

  /** VAL-16 / AC-R9-13 / EC-22：启动时原子将遗留 running 作业标为 interrupted，绝不自动续跑。 */
  markRunningJobsInterrupted = (nowIso = new Date().toISOString()): number => {
    const result = this.getDb()
      .prepare(
        "UPDATE discovery_jobs SET status = 'interrupted', updated_at = ? WHERE status = 'running'",
      )
      .run(nowIso);
    return Number(result.changes);
  };

  getChunkCache = (key: DiscoveryChunkCacheKey): DiscoveryChunkCacheEntry | null => {
    const row = this.getDb()
      .prepare(
        "SELECT doc_hash, chunk_index, model_id, prompt_ver, payload_json, created_at FROM discovery_chunk_cache WHERE doc_hash = ? AND chunk_index = ? AND model_id = ? AND prompt_ver = ?",
      )
      .get(key.doc_hash, key.chunk_index, key.model_id, key.prompt_ver) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    const parsed = DiscoveryChunkCacheEntrySchema.safeParse(row);
    return parsed.success ? parsed.data : null;
  };

  upsertChunkCache = (entry: DiscoveryChunkCacheEntry): void => {
    this.getDb()
      .prepare(
        "INSERT OR REPLACE INTO discovery_chunk_cache (doc_hash, chunk_index, model_id, prompt_ver, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        entry.doc_hash,
        entry.chunk_index,
        entry.model_id,
        entry.prompt_ver,
        entry.payload_json,
        entry.created_at,
      );
  };

  countChunkCache = (): number => {
    const row = this.getDb()
      .prepare("SELECT COUNT(*) AS count FROM discovery_chunk_cache")
      .get() as { count: number };
    return Number(row.count);
  };

  /**
   * 派生当前尚未解决的单文档 AI 发现失败映射（供「数据源」目录树红点、待处理队列与文档页头使用）：
   * 按最近作业倒序扫描；凡当前内容指纹已进入最新完成水位，或存在更新的单篇 completed 作业的文档，
   * 视为已修复清退。
   */
  listUnresolvedDocumentErrors = (
    latestCompletedDocHashes: Readonly<Record<string, string>>,
    currentDocHashes: ReadonlyMap<string, string>,
  ): Map<string, DiscoveryJobDocError> => {
    const errors = new Map<string, DiscoveryJobDocError>();
    const clearedDocIds = new Set<string>();
    for (const [docId, currentHash] of currentDocHashes) {
      if (currentHash && latestCompletedDocHashes[docId] === currentHash) {
        clearedDocIds.add(docId);
      }
    }
    const jobs = this.listRecentJobs(50);
    for (const job of jobs) {
      if (job.scope === "document" && job.document_id && job.status === "completed") {
        clearedDocIds.add(job.document_id);
        continue;
      }
      for (const err of job.doc_errors) {
        if (clearedDocIds.has(err.document_id) || errors.has(err.document_id)) {
          continue;
        }
        errors.set(err.document_id, err);
      }
    }
    return errors;
  };
}
