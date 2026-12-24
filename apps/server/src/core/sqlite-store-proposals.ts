import type { AiRun, Evidence, PendingConcept } from "@cheeses/shared";
import type { RuntimeDocument } from "./read-model.js";
import type { AiRunStatusPatch, NewAiRunRow } from "./sqlite-ai-runs-ops.js";
import type { SqliteIndexEngine } from "./sqlite-engine.js";
import type { SqlitePassageEngine } from "./sqlite-passage-ops.js";
import { matchConceptIdsByFts, matchDocumentIdsByFts } from "./sqlite-search.js";

/**
 * `SqliteFtsReadModelStore` 的 M9 AI 运行态原语基类（契约 06 §5.2：全部仅派生层，
 * 绝不触真身）。宿主 store 需提供 engine 与 pendingConcepts 内存镜像。
 */
export abstract class SqliteProposalStoreBase {
  protected abstract readonly engine: SqliteIndexEngine;
  protected abstract readonly pendingConcepts: Map<string, PendingConcept>;
  abstract readonly documentsById: Map<string, RuntimeDocument>;

  get passages(): SqlitePassageEngine {
    return this.engine.passages;
  }

  /** M9：全量 pending 行回读（重建回填内存镜像用，含 `llm_discovery` M9 扩列字段）。 */
  listAllPendingRows(): PendingConcept[] {
    return this.engine.listAllPendingRows();
  }

  /**
   * 候选证据路径保鲜（#76）：仅回写 `evidence_json` 并同步内存镜像，发现时间等其余列不动。
   */
  updatePendingEvidence(pendingKey: string, evidence: readonly Evidence[]): void {
    this.engine.updatePendingEvidence(pendingKey, evidence);
    const pending = this.pendingConcepts.get(pendingKey);
    if (pending) {
      this.pendingConcepts.set(pendingKey, { ...pending, evidence: [...evidence] });
    }
  }

  /** 批量删除 pending 候选并级联清理引用它们的归并组与候选关系（单事务），同步内存镜像。 */
  removePendingsWithCascade(pendingKeys: readonly string[]): void {
    this.engine.removePendingsWithCascade(pendingKeys);
    for (const key of pendingKeys) {
      this.pendingConcepts.delete(key);
    }
  }

  insertAiRun(run: NewAiRunRow): void {
    this.engine.insertAiRun(run);
  }

  /** 最近 AI 运行记录（started_at DESC），供未解决失败映射取最新非 running 水位（P1 #4）。 */
  getLatestAiRun(): AiRun | null {
    const runs = this.engine.listRecentAiRuns(1);
    return runs[0] ?? null;
  }

  /** 最近一次完成态 discovery 运行（增量判定的 `(document_id, content_hash)` 水位）。 */
  getLatestCompletedRun(taskType: string): AiRun | null {
    return this.engine.getLatestCompletedRun(taskType);
  }

  updateAiRunStatus(runId: string, patch: AiRunStatusPatch): void {
    this.engine.updateAiRunStatus(runId, patch);
  }

  /** v3.7 W3：启动清扫把遗留 running 的证据整理 ai_runs 标中断（绝不自动续跑）。 */
  markEvidenceRunsInterrupted(): number {
    return this.engine.markEvidenceRunsInterrupted();
  }

  /** 分页 FTS5 概念 ID 召回（按 BM25 rank 排序），供 MCP 三路召回跨过未授权概念段（#58）。 */
  matchConceptIdsFts(query: string, limit: number, offset = 0): string[] {
    return matchConceptIdsByFts(this.engine, query, limit, offset);
  }

  /** 分页 FTS5 文档 ID 召回（按 BM25 rank 排序），供 M35 工作台文档续读跨过不可见文档。 */
  matchDocumentIdsFts(query: string, limit: number, offset = 0): string[] {
    return matchDocumentIdsByFts(this.engine, query, limit, offset);
  }
}
