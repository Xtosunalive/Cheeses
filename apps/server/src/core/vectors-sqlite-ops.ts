import type Database from "better-sqlite3";
import { getVaultRuntimePaths } from "../boot/sandbox.js";
import { registerTestSqliteHandle } from "./fs-retry.js";
import { fromVectorBlob, l2Normalize, toVectorBlob } from "./vector-math.js";
import { openVectorsDatabase } from "./vectors-sqlite-health.js";

const DEFAULT_MIN_VECTOR_SIMILARITY = 0.25;

function resolveMinVectorSimilarity(env: Record<string, string | undefined> = process.env): number {
  const raw = env.CHEESES_EMBEDDING_MIN_SCORE?.trim();
  if (!raw) return DEFAULT_MIN_VECTOR_SIMILARITY;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1
    ? parsed
    : DEFAULT_MIN_VECTOR_SIMILARITY;
}

export interface PassageEmbeddingUpsert {
  readonly passageId: string;
  readonly documentId: string;
  readonly contentHash: string;
  readonly passageHash: string;
  readonly modelId: string;
  readonly vector: Float32Array;
  readonly updatedAt?: string;
}

export interface VectorSimilarityHit {
  readonly passage_id: string;
  readonly score: number;
}

interface CachedVectorMatrix {
  readonly passageIds: readonly string[];
  readonly matrix: Float32Array;
  readonly dims: number;
}

/**
 * `.cheeses/vectors.sqlite` 独立派生向量库引擎（ADR-124）：
 * - 按 `LibraryRuntime` 实例隔离；`close()` 后拒绝一切晚到写入；
 * - 删除/重建 `index.sqlite` 时本库完全不受影响。
 */
export class VectorsSqliteEngine {
  readonly dbPath: string;
  private _db: Database.Database;
  private _closed = false;
  private readonly matrixCache = new Map<string, CachedVectorMatrix>();

  private constructor(dbPath: string, db: Database.Database) {
    this.dbPath = dbPath;
    this._db = db;
    registerTestSqliteHandle(() => this.close(), this.dbPath);
  }

  static open(libraryRealDir: string): VectorsSqliteEngine {
    const { vectorsSqlitePath } = getVaultRuntimePaths(libraryRealDir);
    return new VectorsSqliteEngine(
      vectorsSqlitePath,
      openVectorsDatabase(vectorsSqlitePath, false),
    );
  }

  /** MCP stdio 只读打开；缺失或损坏时按无向量库降级，由可写服务负责恢复。 */
  static openReadOnly(libraryRealDir: string): VectorsSqliteEngine | null {
    const { vectorsSqlitePath } = getVaultRuntimePaths(libraryRealDir);
    const db = openVectorsDatabase(vectorsSqlitePath, true);
    return db ? new VectorsSqliteEngine(vectorsSqlitePath, db) : null;
  }

  get db(): Database.Database {
    return this._db;
  }

  isClosed(): boolean {
    return this._closed;
  }

  isReadOnly(): boolean {
    return this._db.readonly;
  }

  upsertEmbeddings(entries: readonly PassageEmbeddingUpsert[]): number {
    if (this._closed || entries.length === 0) return 0;
    const stmt = this._db.prepare(
      `INSERT INTO passage_embeddings
        (passage_id, document_id, content_hash, passage_hash, model_id, dimensions, vector_blob, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(passage_id, model_id) DO UPDATE SET
        document_id = excluded.document_id,
        content_hash = excluded.content_hash,
        passage_hash = excluded.passage_hash,
        dimensions = excluded.dimensions,
        vector_blob = excluded.vector_blob,
        updated_at = excluded.updated_at`,
    );
    let written = 0;
    const now = new Date().toISOString();
    this._db.transaction(() => {
      if (this._closed) return;
      for (const entry of entries) {
        const normalized = l2Normalize(entry.vector);
        stmt.run(
          entry.passageId,
          entry.documentId,
          entry.contentHash,
          entry.passageHash,
          entry.modelId,
          normalized.length,
          toVectorBlob(normalized),
          entry.updatedAt ?? now,
        );
        written += 1;
      }
    })();
    if (written > 0) this.matrixCache.clear();
    return written;
  }

  deleteByDocumentId(documentId: string): number {
    if (this._closed) return 0;
    const res = this._db
      .prepare("DELETE FROM passage_embeddings WHERE document_id = ?")
      .run(documentId);
    this._db
      .prepare("DELETE FROM embedding_isolated_passages WHERE document_id = ?")
      .run(documentId);
    if (res.changes > 0) this.matrixCache.clear();
    return res.changes;
  }

  deleteByDocumentIds(documentIds: readonly string[]): number {
    if (this._closed || documentIds.length === 0) return 0;
    let total = 0;
    const stmt = this._db.prepare("DELETE FROM passage_embeddings WHERE document_id = ?");
    const isoStmt = this._db.prepare(
      "DELETE FROM embedding_isolated_passages WHERE document_id = ?",
    );
    this._db.transaction(() => {
      if (this._closed) return;
      for (const id of documentIds) {
        total += stmt.run(id).changes;
        isoStmt.run(id);
      }
    })();
    if (total > 0) this.matrixCache.clear();
    return total;
  }

  /** 单事务清空全部派生向量与坏段隔离记录（恢复备份后强制失效重建）。 */
  deleteAllEmbeddings(): number {
    if (this._closed || this._db.readonly) return 0;
    let deleted = 0;
    this._db.transaction(() => {
      if (this._closed) return;
      deleted = this._db.prepare("DELETE FROM passage_embeddings").run().changes;
      this._db.prepare("DELETE FROM embedding_isolated_passages").run();
    })();
    if (deleted > 0) this.matrixCache.clear();
    return deleted;
  }

  /** 清理已不在当前有效列表中的旧文档向量（如文件被删除或加入黑名单排除）。 */
  pruneAbsentDocuments(activeDocumentIds: ReadonlySet<string>): number {
    if (this._closed) return 0;
    const rows = this._db
      .prepare("SELECT DISTINCT document_id FROM passage_embeddings")
      .all() as Array<{ document_id: string }>;
    const toDelete = rows.map((r) => r.document_id).filter((id) => !activeDocumentIds.has(id));
    return this.deleteByDocumentIds(toDelete);
  }

  /** 清理单模型下已失效的孤立原段向量与隔离记录（如原段被删除、重切或 PII 策略切为 skip）。 */
  pruneToPassageIds(activePassageIds: ReadonlySet<string>, modelId: string): number {
    if (this._closed) return 0;
    const rows = this._db
      .prepare("SELECT passage_id FROM passage_embeddings WHERE model_id = ?")
      .all(modelId) as Array<{ passage_id: string }>;
    const isoRows = this._db
      .prepare("SELECT passage_id FROM embedding_isolated_passages WHERE model_id = ?")
      .all(modelId) as Array<{ passage_id: string }>;
    const toDelete = new Set<string>();
    for (const r of rows) {
      if (!activePassageIds.has(r.passage_id)) toDelete.add(r.passage_id);
    }
    for (const r of isoRows) {
      if (!activePassageIds.has(r.passage_id)) toDelete.add(r.passage_id);
    }
    if (toDelete.size === 0) return 0;
    let deleted = 0;
    const stmt = this._db.prepare(
      "DELETE FROM passage_embeddings WHERE passage_id = ? AND model_id = ?",
    );
    const isoStmt = this._db.prepare(
      "DELETE FROM embedding_isolated_passages WHERE passage_id = ? AND model_id = ?",
    );
    this._db.transaction(() => {
      if (this._closed) return;
      for (const passageId of toDelete) {
        deleted += stmt.run(passageId, modelId).changes;
        isoStmt.run(passageId, modelId);
      }
    })();
    if (deleted > 0) this.matrixCache.clear();
    return deleted;
  }

  /** 持久化隔离坏段：同 passage_hash + model_id 下次扫描不再重复外发。 */
  upsertIsolatedPassage(entry: {
    readonly passageId: string;
    readonly documentId: string;
    readonly passageHash: string;
    readonly modelId: string;
    readonly reason: string;
  }): void {
    if (this._closed) return;
    this._db
      .prepare(
        `INSERT INTO embedding_isolated_passages (
          passage_id, document_id, passage_hash, model_id, reason, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(passage_id, model_id) DO UPDATE SET
          document_id = excluded.document_id,
          passage_hash = excluded.passage_hash,
          reason = excluded.reason,
          updated_at = excluded.updated_at`,
      )
      .run(
        entry.passageId,
        entry.documentId,
        entry.passageHash,
        entry.modelId,
        entry.reason.slice(0, 300),
        new Date().toISOString(),
      );
  }

  countIsolatedPassages(modelId?: string): number {
    if (this._closed) return 0;
    if (modelId) {
      const row = this._db
        .prepare("SELECT COUNT(*) AS n FROM embedding_isolated_passages WHERE model_id = ?")
        .get(modelId) as { n: number };
      return row.n;
    }
    const row = this._db.prepare("SELECT COUNT(*) AS n FROM embedding_isolated_passages").get() as {
      n: number;
    };
    return row.n;
  }

  /** 筛选尚未向量化、passage_hash 已变化、且未被持久隔离的 passageId。 */
  filterStaleOrMissing(
    candidates: ReadonlyArray<{ readonly passageId: string; readonly passageHash: string }>,
    modelId: string,
  ): Set<string> {
    if (this._closed || candidates.length === 0) return new Set();
    const existing = new Map<string, string>();
    const rows = this._db
      .prepare("SELECT passage_id, passage_hash FROM passage_embeddings WHERE model_id = ?")
      .all(modelId) as Array<{ passage_id: string; passage_hash: string }>;
    for (const row of rows) {
      existing.set(row.passage_id, row.passage_hash);
    }
    const isolated = new Map<string, string>();
    const isoRows = this._db
      .prepare(
        "SELECT passage_id, passage_hash FROM embedding_isolated_passages WHERE model_id = ?",
      )
      .all(modelId) as Array<{ passage_id: string; passage_hash: string }>;
    for (const row of isoRows) {
      isolated.set(row.passage_id, row.passage_hash);
    }
    const missing = new Set<string>();
    for (const c of candidates) {
      if (
        existing.get(c.passageId) !== c.passageHash &&
        isolated.get(c.passageId) !== c.passageHash
      ) {
        missing.add(c.passageId);
      }
    }
    return missing;
  }

  countEmbeddings(modelId?: string): number {
    if (this._closed) return 0;
    if (modelId) {
      const row = this._db
        .prepare("SELECT COUNT(*) AS n FROM passage_embeddings WHERE model_id = ?")
        .get(modelId) as { n: number };
      return row.n;
    }
    const row = this._db.prepare("SELECT COUNT(*) AS n FROM passage_embeddings").get() as {
      n: number;
    };
    return row.n;
  }

  private getOrLoadMatrix(modelId: string, dims: number): CachedVectorMatrix | null {
    const cacheKey = `${modelId}:${dims}`;
    const cached = this.matrixCache.get(cacheKey);
    if (cached) return cached;
    let rows: Array<{ passage_id: string; vector_blob: Buffer }>;
    try {
      rows = this._db
        .prepare(
          "SELECT passage_id, vector_blob FROM passage_embeddings WHERE model_id = ? AND dimensions = ?",
        )
        .all(modelId, dims) as Array<{ passage_id: string; vector_blob: Buffer }>;
    } catch (error) {
      if (error instanceof Error && error.message.includes("no such table")) return null;
      throw error;
    }
    const passageIds = new Array<string>(rows.length);
    const matrix = new Float32Array(rows.length * dims);
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]!;
      passageIds[i] = row.passage_id;
      const vec = fromVectorBlob(row.vector_blob);
      if (vec.length === dims) matrix.set(vec, i * dims);
    }
    const entry: CachedVectorMatrix = { passageIds, matrix, dims };
    if (!this._db.readonly) {
      this.matrixCache.set(cacheKey, entry);
    }
    return entry;
  }

  /** Node 进程内余弦点积 Top-K 召回（零 Python / 零 sqlite-vec，扁平矩阵缓存 + 最低相似度阈值）。 */
  searchTopK(
    queryVector: Float32Array,
    modelId: string,
    limit: number,
    minScore = resolveMinVectorSimilarity(),
  ): VectorSimilarityHit[] {
    if (this._closed || limit <= 0 || queryVector.length === 0) return [];
    const normalizedQuery = l2Normalize(queryVector);
    const dims = normalizedQuery.length;
    const loaded = this.getOrLoadMatrix(modelId, dims);
    if (!loaded || loaded.passageIds.length === 0) return [];

    const { passageIds, matrix } = loaded;
    const hits: VectorSimilarityHit[] = [];
    for (let i = 0; i < passageIds.length; i += 1) {
      const offset = i * dims;
      let score = 0;
      for (let d = 0; d < dims; d += 1) {
        score += (normalizedQuery[d] ?? 0) * (matrix[offset + d] ?? 0);
      }
      if (Number.isFinite(score) && score >= minScore) {
        hits.push({ passage_id: passageIds[i]!, score });
      }
    }
    hits.sort((a, b) => b.score - a.score || a.passage_id.localeCompare(b.passage_id));
    return hits.slice(0, limit);
  }

  close(): void {
    if (this._closed) return;
    this._closed = true;
    this.matrixCache.clear();
    try {
      this._db.close();
    } catch {
      // already closed
    }
  }
}
