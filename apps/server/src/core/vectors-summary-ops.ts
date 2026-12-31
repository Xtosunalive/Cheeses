import type { VectorsSqliteEngine } from "./vectors-sqlite-ops.js";
import { VECTORS_SUMMARY_DDL_STATEMENTS } from "./vectors-summary-schema.js";

export interface PassageSummaryRow {
  readonly passage_id: string;
  readonly document_id: string;
  readonly content_hash: string;
  readonly passage_hash: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly model_id: string;
  readonly prompt_ver: string;
  readonly pii_policy_hash: string;
  readonly l0_text: string;
  readonly l1_facts_json: string;
  readonly status: string;
  readonly error_message: string | null;
  readonly updated_at: string;
}

export interface PassageSummaryUpsert {
  readonly passageId: string;
  readonly documentId: string;
  readonly contentHash: string;
  readonly passageHash: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly modelId: string;
  readonly promptVer: string;
  readonly piiPolicyHash: string;
  readonly l0Text: string;
  readonly l1Facts: readonly string[];
  readonly status: "ready" | "failed";
  readonly errorMessage?: string | null;
  readonly updatedAt?: string;
}

/** 按需摘要缓存操作，仅可写服务负责建表和清理。 */
export class VectorsSummaryOps {
  private readonly readOnly: boolean;

  constructor(
    private readonly vectors: VectorsSqliteEngine,
    options?: { readonly readOnly?: boolean },
  ) {
    this.readOnly = options?.readOnly === true;
    if (!this.readOnly && !vectors.isClosed()) {
      vectors.db.transaction(() => {
        for (const ddl of VECTORS_SUMMARY_DDL_STATEMENTS) vectors.db.exec(ddl);
      })();
    }
  }

  private isMissingTableError(error: unknown): boolean {
    return error instanceof Error && error.message.includes("no such table");
  }

  isClosed(): boolean {
    return this.vectors.isClosed();
  }

  getSummary(passageId: string, modelId: string, promptVer: string): PassageSummaryRow | null {
    if (this.vectors.isClosed()) return null;
    try {
      const row = this.vectors.db
        .prepare(
          "SELECT * FROM passage_summaries WHERE passage_id = ? AND model_id = ? AND prompt_ver = ?",
        )
        .get(passageId, modelId, promptVer) as PassageSummaryRow | undefined;
      return row ?? null;
    } catch (error) {
      if (this.isMissingTableError(error)) return null;
      throw error;
    }
  }

  getLatestSummaryForPassage(passageId: string): PassageSummaryRow | null {
    if (this.vectors.isClosed()) return null;
    try {
      const row = this.vectors.db
        .prepare(
          "SELECT * FROM passage_summaries WHERE passage_id = ? ORDER BY updated_at DESC LIMIT 1",
        )
        .get(passageId) as PassageSummaryRow | undefined;
      return row ?? null;
    } catch (error) {
      if (this.isMissingTableError(error)) return null;
      throw error;
    }
  }

  upsertSummary(entry: PassageSummaryUpsert): boolean {
    if (this.readOnly || this.vectors.isClosed()) return false;
    const now = entry.updatedAt ?? new Date().toISOString();
    const res = this.vectors.db
      .prepare(
        `INSERT INTO passage_summaries (
          passage_id, document_id, content_hash, passage_hash,
          start_line, end_line, model_id, prompt_ver, pii_policy_hash,
          l0_text, l1_facts_json, status, error_message, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(passage_id, model_id, prompt_ver) DO UPDATE SET
          document_id = excluded.document_id, content_hash = excluded.content_hash,
          passage_hash = excluded.passage_hash, start_line = excluded.start_line,
          end_line = excluded.end_line, pii_policy_hash = excluded.pii_policy_hash,
          l0_text = excluded.l0_text, l1_facts_json = excluded.l1_facts_json,
          status = excluded.status, error_message = excluded.error_message,
          updated_at = excluded.updated_at`,
      )
      .run(
        entry.passageId,
        entry.documentId,
        entry.contentHash,
        entry.passageHash,
        entry.startLine,
        entry.endLine,
        entry.modelId,
        entry.promptVer,
        entry.piiPolicyHash,
        entry.l0Text,
        JSON.stringify(entry.l1Facts),
        entry.status,
        entry.errorMessage ?? null,
        now,
      );
    return res.changes > 0;
  }

  deleteByDocumentIds(documentIds: readonly string[]): number {
    return this.deleteByColumnIds("document_id", documentIds);
  }

  deleteByPassageIds(passageIds: readonly string[]): number {
    return this.deleteByColumnIds("passage_id", passageIds);
  }

  private deleteByColumnIds(column: "document_id" | "passage_id", ids: readonly string[]): number {
    if (this.readOnly || this.vectors.isClosed() || ids.length === 0) return 0;
    let total = 0;
    const stmt = this.vectors.db.prepare(`DELETE FROM passage_summaries WHERE ${column} = ?`);
    this.vectors.db.transaction(() => {
      if (this.vectors.isClosed()) return;
      for (const id of ids) total += stmt.run(id).changes;
    })();
    return total;
  }

  pruneAbsentDocuments(activeDocIds: ReadonlySet<string>): number {
    if (this.readOnly || this.vectors.isClosed()) return 0;
    const rows = this.vectors.db
      .prepare("SELECT DISTINCT document_id FROM passage_summaries")
      .all() as Array<{ document_id: string }>;
    return this.deleteByDocumentIds(
      rows.map((r) => r.document_id).filter((id) => !activeDocIds.has(id)),
    );
  }

  /** 清理已不在当前活跃原段集合中的孤儿摘要行（含 ready 与 failed 态）。 */
  pruneOrphanSummaries(activePassageIds: ReadonlySet<string>): number {
    if (this.readOnly || this.vectors.isClosed()) return 0;
    const rows = this.vectors.db
      .prepare("SELECT DISTINCT passage_id FROM passage_summaries")
      .all() as Array<{ passage_id: string }>;
    return this.deleteByPassageIds(
      rows.map((r) => r.passage_id).filter((id) => !activePassageIds.has(id)),
    );
  }

  /** 清理单篇文档下已不在当前活跃原段集合中的孤儿摘要行（如改写前 64 字或标题导致 passage_id 变化）。 */
  pruneOrphanSummariesForDocument(
    documentId: string,
    activePassageIds: ReadonlySet<string>,
  ): number {
    if (this.readOnly || this.vectors.isClosed()) return 0;
    const rows = this.vectors.db
      .prepare("SELECT DISTINCT passage_id FROM passage_summaries WHERE document_id = ?")
      .all(documentId) as Array<{ passage_id: string }>;
    const stale = rows.map((r) => r.passage_id).filter((id) => !activePassageIds.has(id));
    if (stale.length === 0) return 0;
    let total = 0;
    const stmt = this.vectors.db.prepare(
      "DELETE FROM passage_summaries WHERE document_id = ? AND passage_id = ?",
    );
    this.vectors.db.transaction(() => {
      if (this.vectors.isClosed()) return;
      for (const pid of stale) total += stmt.run(documentId, pid).changes;
    })();
    return total;
  }

  deleteAllSummaries(): number {
    if (this.readOnly || this.vectors.isClosed()) return 0;
    return this.vectors.db.prepare("DELETE FROM passage_summaries").run().changes;
  }

  countStaleDocumentSummaries(
    modelId: string,
    promptVer: string,
    piiPolicyHash: string,
    activePassages: ReadonlyMap<
      string,
      { readonly contentHash: string; readonly passageHash: string }
    >,
  ): number {
    if (this.vectors.isClosed()) return 0;
    const rows = this.vectors.db
      .prepare(
        `SELECT passage_id, document_id, content_hash, passage_hash, pii_policy_hash
         FROM passage_summaries
         WHERE model_id = ? AND prompt_ver = ? AND status = 'ready'`,
      )
      .all(modelId, promptVer) as Array<{
      passage_id: string;
      document_id: string;
      content_hash: string;
      passage_hash: string;
      pii_policy_hash: string;
    }>;
    const staleDocumentIds = new Set<string>();
    for (const row of rows) {
      const active = activePassages.get(row.passage_id);
      if (!active) continue;
      if (
        row.content_hash !== active.contentHash ||
        row.passage_hash !== active.passageHash ||
        row.pii_policy_hash !== piiPolicyHash
      ) {
        staleDocumentIds.add(row.document_id);
      }
    }
    return staleDocumentIds.size;
  }
}
