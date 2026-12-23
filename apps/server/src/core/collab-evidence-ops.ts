import crypto from "node:crypto";
import { CheesesError } from "@cheeses/shared";
import type { EvidenceEventDateResolver } from "./collab-evidence-event-ops.js";
import { sanitizeExcludedDocumentInTx } from "./collab-evidence-sanitize.js";
import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";

/**
 * v3.7 W2 历史证据写入层（ADR-118 / ADR-119 / 契约 06 §证据留存与恢复）：
 * - 历史写入器 {@link createEvidenceWriter} 在 `createLibraryRuntime` 装配时一次性绑定目标
 *   `library_id` 与该库 collab.sqlite 句柄（不读全局活动库 ID）；旧运行态关闭后句柄已关，
 *   晚到写入经 {@link assertWriterOpen} 拒绝并由调用方记 sync_logs 后丢弃（ADR-119）。
 * - 观察行、序号与片段行在 collab.sqlite 单事务内提交：序号取 `source_sequence_counters`
 *   并以 `MAX(source_sequence)+1` 兜底，失败整体回滚，下次成功实扫按已提交记录补缺。
 * - 同哈希幂等归程序判定（`evidence-capture.ts` 只比同库同身份**最新**观察，不按任意历史
 *   哈希跳过）；存储层不按内容唯一，与 W1 契约注释一致。
 * - 排除清理：清除片段原文（`excerpt = ''`）并把观察行 `relative_path` 替换为不可能匹配
 *   真实文件的非空脱敏标识（NUL 前缀，任何真实文件系统都禁用 NUL，见
 *   {@link maskedExcludedPath}），供重新开放判定；关联的组理由/模型指纹、事件理由与
 *   库内水位按最小关联一并清除（旧完成记录不得跳过），哈希与序号保留（ADR-118）。
 * - 历史起点：恢复 2.2.0 旧包后八表为空，{@link recordHistoryStartIfEmpty} 记一行起点，
 *   不补造任何旧观察；恢复新包时已有数据，零插入（序号随快照连续）。
 */

/** 排除脱敏路径前缀：NUL 字节不可能出现在真实文件名中，绝无冒充真实路径的可能。 */
const EXCLUDED_PATH_PREFIX = "\u0000excluded/";

/** 初始批固定批次 ID：首扫与其补采共用，批内序号不判知识时序（ADR-119）。 */
export const EVIDENCE_INITIAL_BATCH_ID = "initial";

export function maskedExcludedPath(documentId: string): string {
  return `${EXCLUDED_PATH_PREFIX}${documentId}`;
}

export function isExcludedMaskedPath(relativePath: string): boolean {
  return relativePath.startsWith(EXCLUDED_PATH_PREFIX);
}

interface EvidenceFragmentInput {
  readonly documentId: string;
  readonly contentHash: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly rangeHash: string;
  readonly excerptSha256: string;
}

/** W2 全部合法原段只存定位与哈希：`excerpt` 恒为空串（读侧经 loadCurrentSource 实时回读）。 */
interface EvidenceObservationInput {
  readonly documentId: string;
  readonly relativePath: string;
  readonly contentHash: string;
  readonly batchId: string;
  readonly initialBatch: boolean;
  readonly fragments: readonly EvidenceFragmentInput[];
  readonly observedAt: string;
}

interface ObservationRow {
  readonly source_sequence: number;
  readonly document_id: string;
  readonly relative_path: string;
  readonly content_hash: string;
  readonly batch_id: string;
  readonly initial_batch: number;
  readonly excerpt_count: number;
  readonly observed_at: string;
}

export interface EvidenceWriter {
  readonly libraryId: string;
  assertOpen(): void;
  getLatestObservation(documentId: string): ObservationRow | null;
  getObservationBySequence(documentId: string, sourceSequence: number): ObservationRow | null;
  hasAnyObservation(): boolean;
  /**
   * 初始批边界时间：取 `evidence_history_starts` 起点时间——
   * - 已有起点（2.2.0 旧包恢复 / 首次采集尝试前登记的 `initial_batch` 边界）→ 直接用，
   *   不靠成功观察反推（首批全失败时补采仍归回原初始批）；
   * - 无起点但已有观察（恢复新包）→ 用最早观察时间兜底，不插行；
   * - 两者皆无（新装 / 原地升级首次采集）→ 先登记 `initial_batch` 边界行再返回当前时间。
   */
  getInitialBoundary(now: string): string;
  recordObservation(input: EvidenceObservationInput): {
    sourceSequence: number;
    excerptCount: number;
  };
  updateObservationLocation(documentId: string, relativePath: string): void;
  /** W4：`deps.resolveEventDate` 透传失效引擎，供独立事件重验使用（缺省日期未知）。 */
  sanitizeExcludedDocument(
    documentId: string,
    clearedAt: string,
    deps?: { readonly resolveEventDate?: EvidenceEventDateResolver },
  ): number;
  recordHistoryStartIfEmpty(reason: string, startedAt: string): boolean;
}

type WriterDeps = { readonly collab: CollabSqliteEngine; readonly libraryId: string };

/** 句柄守卫：旧运行态关闭（切库 A→B / 备份替换）后的晚到写入一律拒绝（ADR-119）。 */
function assertWriterOpen(collab: CollabSqliteEngine): void {
  if (!collab.db.open) {
    throw new CheesesError(
      409,
      "EVIDENCE_RUNTIME_CLOSED",
      "历史记录运行态已关闭，晚到写入已拒绝。",
      {
        remediation: "该观察将在下次有效扫描中按幂等规则补记。",
      },
    );
  }
}

/** 查询组：最新观察、初始批最早观察时间、库内是否有观察。 */
function createObservationQueries(collab: CollabSqliteEngine) {
  return {
    getLatestObservation(libraryId: string, documentId: string): ObservationRow | null {
      return (
        (collab.db
          .prepare(
            `SELECT source_sequence, document_id, relative_path, content_hash,
                    batch_id, initial_batch, excerpt_count, observed_at
             FROM source_versions
             WHERE library_id = ? AND document_id = ?
             ORDER BY source_sequence DESC LIMIT 1`,
          )
          .get(libraryId, documentId) as ObservationRow | undefined) ?? null
      );
    },
    getEarliestInitialObservedAt(libraryId: string): string | null {
      return (
        (
          collab.db
            .prepare(
              "SELECT MIN(observed_at) AS observed_at FROM source_versions WHERE library_id = ? AND initial_batch = 1",
            )
            .get(libraryId) as { observed_at: string | null }
        ).observed_at ?? null
      );
    },
    getObservationBySequence(
      libraryId: string,
      documentId: string,
      sourceSequence: number,
    ): ObservationRow | null {
      return (
        (collab.db
          .prepare(
            `SELECT source_sequence, document_id, relative_path, content_hash,
                    batch_id, initial_batch, excerpt_count, observed_at
             FROM source_versions
             WHERE library_id = ? AND document_id = ? AND source_sequence = ?`,
          )
          .get(libraryId, documentId, sourceSequence) as ObservationRow | undefined) ?? null
      );
    },
    getHistoryStart(libraryId: string): { started_at: string; reason: string } | null {
      return (
        (collab.db
          .prepare("SELECT started_at, reason FROM evidence_history_starts WHERE library_id = ?")
          .get(libraryId) as { started_at: string; reason: string } | undefined) ?? null
      );
    },
    hasAnyObservation(libraryId: string): boolean {
      return (
        (
          collab.db
            .prepare("SELECT COUNT(*) AS count FROM source_versions WHERE library_id = ?")
            .get(libraryId) as { count: number }
        ).count > 0
      );
    },
  };
}

/**
 * 观察行 + 序号计数 + 片段行同一事务提交；任一失败整体回滚，序号不泄漏空洞。
 * W2 片段 `excerpt` 恒为空串（只存定位与哈希）。
 */
function recordObservationInTx(
  collab: CollabSqliteEngine,
  libraryId: string,
  input: EvidenceObservationInput,
): { sourceSequence: number; excerptCount: number } {
  const insertRecord = collab.db.prepare(
    `INSERT INTO evidence_records (
       evidence_id, library_id, document_id, source_sequence, content_hash,
       start_line, end_line, range_hash, excerpt, excerpt_sha256, captured_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`,
  );
  const tx = collab.db.transaction(() => {
    collab.db
      .prepare(
        "INSERT OR IGNORE INTO source_sequence_counters (library_id, next_sequence) VALUES (?, 1)",
      )
      .run(libraryId);
    const counter = collab.db
      .prepare("SELECT next_sequence FROM source_sequence_counters WHERE library_id = ?")
      .get(libraryId) as { next_sequence: number };
    const maxUsed = collab.db
      .prepare(
        "SELECT COALESCE(MAX(source_sequence), 0) AS max_seq FROM source_versions WHERE library_id = ?",
      )
      .get(libraryId) as { max_seq: number };
    const sequence = Math.max(counter.next_sequence, maxUsed.max_seq + 1);
    collab.db
      .prepare(
        `INSERT INTO source_versions (
           library_id, source_sequence, document_id, relative_path, content_hash,
           batch_id, initial_batch, excerpt_count, observed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        libraryId,
        sequence,
        input.documentId,
        input.relativePath,
        input.contentHash,
        input.batchId,
        input.initialBatch ? 1 : 0,
        input.fragments.length,
        input.observedAt,
      );
    for (const fragment of input.fragments) {
      insertRecord.run(
        crypto.randomUUID(),
        libraryId,
        input.documentId,
        sequence,
        input.contentHash,
        fragment.startLine,
        fragment.endLine,
        fragment.rangeHash,
        fragment.excerptSha256,
        input.observedAt,
      );
    }
    collab.db
      .prepare("UPDATE source_sequence_counters SET next_sequence = ? WHERE library_id = ?")
      .run(sequence + 1, libraryId);
    return sequence;
  });
  return { sourceSequence: tx(), excerptCount: input.fragments.length };
}

/**
 * 排除清理委托 `collab-evidence-sanitize.ts`：面向该文档全部片段记录、
 * 级联最小清除组内容与同组事件、按组精确删本组水位，幂等返回本次真正清掉的原文行数。
 */

export function createEvidenceWriter(deps: WriterDeps): EvidenceWriter {
  const { collab, libraryId } = deps;
  const queries = createObservationQueries(collab);
  const writer: EvidenceWriter = {
    libraryId,
    assertOpen: () => assertWriterOpen(collab),
    getLatestObservation: (documentId) => {
      assertWriterOpen(collab);
      return queries.getLatestObservation(libraryId, documentId);
    },
    getObservationBySequence: (documentId, sourceSequence) => {
      assertWriterOpen(collab);
      return queries.getObservationBySequence(libraryId, documentId, sourceSequence);
    },
    getInitialBoundary: (now) => {
      assertWriterOpen(collab);
      const start = queries.getHistoryStart(libraryId);
      if (start) return start.started_at;
      if (queries.hasAnyObservation(libraryId)) {
        // 恢复新包：观察随快照连续且无起点行（空 2.3.0 不误记 2.2 起点），
        // 初始边界按最早观察时间兜底，不插行。
        const earliest = queries.getEarliestInitialObservedAt(libraryId);
        if (earliest) return earliest;
        return (
          (
            collab.db
              .prepare(
                "SELECT MIN(observed_at) AS observed_at FROM source_versions WHERE library_id = ?",
              )
              .get(libraryId) as { observed_at: string | null }
          ).observed_at ?? now
        );
      }
      // 首次采集尝试前先持久化初始边界：首批全失败重启后补采仍归回原初始批。
      collab.db
        .prepare(
          "INSERT INTO evidence_history_starts (library_id, started_at, reason) VALUES (?, ?, 'initial_batch')",
        )
        .run(libraryId, now);
      return now;
    },
    hasAnyObservation: () => {
      assertWriterOpen(collab);
      return queries.hasAnyObservation(libraryId);
    },
    recordObservation: (input) => {
      assertWriterOpen(collab);
      return recordObservationInTx(collab, libraryId, input);
    },
    /** 同身份同内容移位只更新定位；已脱敏的排除记录不得被移动复活（ADR-118）。 */
    updateObservationLocation: (documentId, relativePath) => {
      assertWriterOpen(collab);
      collab.db
        .prepare(
          "UPDATE source_versions SET relative_path = ? WHERE library_id = ? AND document_id = ? AND relative_path <> ?",
        )
        .run(relativePath, libraryId, documentId, maskedExcludedPath(documentId));
    },
    sanitizeExcludedDocument: (documentId, clearedAt, sanitizeDeps) => {
      assertWriterOpen(collab);
      return sanitizeExcludedDocumentInTx(
        collab,
        libraryId,
        documentId,
        maskedExcludedPath(documentId),
        clearedAt,
        sanitizeDeps,
      );
    },
    /** 八表为空（2.2.0 旧包恢复 / 新表空）时记一行历史起点；已有数据零插入。 */
    recordHistoryStartIfEmpty: (reason, startedAt) => {
      assertWriterOpen(collab);
      const tx = collab.db.transaction(() => {
        const start = collab.db
          .prepare("SELECT COUNT(*) AS count FROM evidence_history_starts WHERE library_id = ?")
          .get(libraryId) as { count: number };
        if (start.count > 0) return false;
        if (queries.hasAnyObservation(libraryId)) return false;
        collab.db
          .prepare(
            "INSERT INTO evidence_history_starts (library_id, started_at, reason) VALUES (?, ?, ?)",
          )
          .run(libraryId, startedAt, reason);
        return true;
      });
      return tx();
    },
  };
  return writer;
}
