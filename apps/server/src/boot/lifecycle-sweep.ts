import {
  type ChangeProposal,
  LIFECYCLE_SWEEP_ACTION_ID,
  PENDING_PROPOSAL_TTL_DAYS,
  WIKI_DRAFT_TTL_DAYS,
} from "@cheeses/shared";
import type { AuditChainManager } from "../core/audit-chain.js";
import { type CollabSqliteEngine, expireStalePendingProposals } from "../core/collab-sqlite-ops.js";
import type { ReadModelStore } from "../core/read-model.js";

/**
 * v2.1 M19 启动遗留生命周期清扫（ARE `DRAFT_LIFECYCLE` / `ADR-099`，契约 `06 §5.6`）：
 * - 过龄 `wiki_drafts`（TTL 14 天）整行清退（派生层，写入时清扫另见 store 基类）；
 * - 挂起 `change_proposals`（TTL 30 天）置 `expired` + 补 `resolved_at`（零 DDL，
 *   逐条落 `activity_events` 与 `governance` 游标，见 collab ops）；
 * - 本次清扫实际回收了任何条目时，以 `system` 身份追加一条哈希审计链记录
 *   （`action_id = "lifecycle.sweep"`，`detail_summary` 随上下文自动带 `corr=` 前缀）。
 * 读取时惰性判定（Steward 队列 / 我的申请查询前）由治理服务编排层复用
 * `expireStalePendingProposals` 挂载（服务端编排职责）。
 */
export interface LifecycleSweepHandles {
  readonly store: ReadModelStore;
  readonly collab: CollabSqliteEngine;
  readonly auditChain: AuditChainManager;
}

export interface LifecycleSweepResult {
  readonly expiredProposals: ChangeProposal[];
  readonly purgedWikiDrafts: number;
  readonly interruptedDiscoveryJobs: number;
  /** v3.7 W3：启动遗留 running 的证据整理作业标中断（绝不自动续跑）。 */
  readonly interruptedEvidenceRuns: number;
}

export async function runStartupLifecycleSweep(
  handles: LifecycleSweepHandles,
): Promise<LifecycleSweepResult> {
  const expiredProposals = expireStalePendingProposals(handles.collab, PENDING_PROPOSAL_TTL_DAYS);
  const purgedWikiDrafts = handles.store.purgeExpiredWikiDrafts?.(WIKI_DRAFT_TTL_DAYS) ?? 0;
  // v3.0 M22（VAL-16 / AC-R9-13 / EC-22）：启动遗留 running 异步发现作业一律原子标 interrupted，绝不自动续跑。
  const interruptedDiscoveryJobs = handles.store.discoveryJobs?.markRunningJobsInterrupted() ?? 0;
  // v3.7 W3：启动遗留 running 的证据整理 ai_runs 同样标中断（队列在内存，重启不偷跑）。
  const interruptedEvidenceRuns = handles.store.markEvidenceRunsInterrupted?.() ?? 0;

  if (expiredProposals.length > 0 || purgedWikiDrafts > 0) {
    handles.auditChain.appendAndFlush({
      actorUserId: "system",
      actorRole: "system",
      actionId: LIFECYCLE_SWEEP_ACTION_ID,
      riskTier: "L3",
      targetRef: "lifecycle",
      outcome: "ok",
      detailSummary: `生命周期清扫：过期挂起提案 ${expiredProposals.length} 条、过龄 Wiki 草稿 ${purgedWikiDrafts} 条已回收`,
    });
  }

  return { expiredProposals, purgedWikiDrafts, interruptedDiscoveryJobs, interruptedEvidenceRuns };
}
