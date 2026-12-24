import type { AiAuditLog, AiRun, Evidence, NewAiAuditLog, PendingConcept } from "@cheeses/shared";
import type Database from "better-sqlite3";
import {
  appendAiAuditLogOp,
  listRecentAiRunsOp,
  listRecentAuditLogsOp,
  pruneExpiredAuditLogsOp,
  readDocumentPiiMarksOp,
  upsertPendingOp,
} from "./sqlite-ai-ops.js";
import {
  type AiRunStatusPatch,
  type NewAiRunRow,
  getLatestCompletedRunOp,
  insertAiRunOp,
  markEvidenceRunsInterruptedOp,
  updateAiRunStatusOp,
} from "./sqlite-ai-runs-ops.js";
import { listAllPendingRowsOp, updatePendingEvidenceOp } from "./sqlite-proposal-ops.js";

/**
 * `.cheeses/index.sqlite` M9 AI 提案与 AI 运行态写读原语组合件（契约 06 §5.2/§5.3）：
 * ai_audit_logs / ai_runs / synonym_clusters / pending_relations / wiki_drafts /
 * pending_concepts 的落库原语集中于此，`SqliteIndexEngine` 以组合 + 自绑定别名复用
 * （宿主公开方法名与行为不变，同时满足单文件 ≤400 行门禁）。方法统一为箭头属性自绑定，
 * 宿主可安全做 `xxx = this.proposals.xxx` 别名转发；`getDb` 惰性取当前连接
 * （recreateCleanDatabase 换库后依旧指向新连接，事务/savepoint 语义与原实现一致）。
 */
export class SqliteAiProposalEngine {
  private readonly getDb: () => Database.Database;
  private readonly markNeedsRebuild: (reason: string) => void;

  constructor(getDb: () => Database.Database, markNeedsRebuild: (reason: string) => void) {
    this.getDb = getDb;
    this.markNeedsRebuild = markNeedsRebuild;
  }

  private tx<T>(fn: () => T): T {
    return this.getDb().transaction(fn)();
  }

  // --- v1.0 AI 提案与审计（契约 06 §5.2/§5.3） ---

  /** 审计过期清理（启动时 / 修改保留天数时调用）；返回删除行数。 */
  pruneExpiredAuditLogs = (retentionDays: number): number =>
    pruneExpiredAuditLogsOp(this.getDb(), retentionDays);

  /** 追加 AI/PII/MCP 审计流水（按保留天数抽样触发过期清理，契约 06 §5.3）。 */
  appendAiAuditLog = (entry: NewAiAuditLog, retentionDays?: number): AiAuditLog =>
    this.tx(() => appendAiAuditLogOp(this.getDb(), entry, retentionDays));

  /** 最近 AI/PII/MCP 审计流水（created_at DESC），统一「运行与审计流水」查询用；可按关联 ID 过滤。 */
  listRecentAuditLogs = (limit: number, correlationId?: string): AiAuditLog[] =>
    listRecentAuditLogsOp(this.getDb(), limit, this.markNeedsRebuild, correlationId);

  /** 最近 AI 运行记录（started_at DESC），`GET /api/ai/status` last_run 数据源。 */
  listRecentAiRuns = (limit: number): AiRun[] =>
    listRecentAiRunsOp(this.getDb(), limit, this.markNeedsRebuild);

  /** 已持久化文档 PII 系统标记（ADR-056：关闭检测/重启重建时保留既有标记）。 */
  readDocumentPiiMarks = () => readDocumentPiiMarksOp(this.getDb());

  // --- pending_concepts 全量回读与事务级清理 ---

  /** 全量 pending 行回读（重建后回填内存镜像 / 管线增量去重共用；含 M9 扩列字段）。 */
  listAllPendingRows = (): PendingConcept[] => listAllPendingRowsOp(this.getDb());

  /** 证据路径保鲜（#76）：仅回写候选 `evidence_json`，发现时间等其余列不动。 */
  updatePendingEvidence = (pendingKey: string, evidence: readonly Evidence[]): void => {
    updatePendingEvidenceOp(this.getDb(), pendingKey, JSON.stringify(evidence));
  };

  /** 事务内批量删除 pending 候选（防悬空引用）。 */
  removePendingsWithCascade = (pendingKeys: readonly string[]): void => {
    this.tx(() => {
      for (const key of pendingKeys) {
        this.getDb().prepare("DELETE FROM pending_concepts WHERE pending_key = ?").run(key);
      }
    });
  };

  // --- ai_runs 写入与增量水位 ---

  insertAiRun = (run: NewAiRunRow): void => {
    insertAiRunOp(this.getDb(), run);
  };

  /** 最近一次完成态 discovery 运行（增量判定的 `(document_id, content_hash)` 水位）。 */
  getLatestCompletedRun = (taskType: string): AiRun | null =>
    getLatestCompletedRunOp(this.getDb(), taskType);

  updateAiRunStatus = (runId: string, patch: AiRunStatusPatch): void => {
    updateAiRunStatusOp(this.getDb(), runId, patch);
  };

  /** v3.7 W3：启动清扫把遗留 running 的证据整理作业标中断（绝不自动续跑）。 */
  markEvidenceRunsInterrupted = (): number => markEvidenceRunsInterruptedOp(this.getDb());
}
