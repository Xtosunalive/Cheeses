import {
  type ChangeProposal,
  LIFECYCLE_SWEEP_ACTION_ID,
  PENDING_PROPOSAL_TTL_DAYS,
} from "@cheeses/shared";
import type { AuditChainManager } from "../../core/audit-chain.js";
import {
  type CollabSqliteEngine,
  expireStalePendingProposals,
} from "../../core/collab-sqlite-ops.js";

/**
 * v2.1 M19（ARE `DRAFT_LIFECYCLE`，契约 `06 §5.6`）：读取 / 裁决前惰性过期判定。
 * - 幂等且零回收零成本：无超龄 `pending` 提案时等价一次空查询；
 * - 本次实际回收了条目时，以 `system` 身份补一条 `lifecycle.sweep` 哈希审计
 *   （口径与 boot 启动清扫一致；`detail_summary` 随关联上下文自动带 `corr=` 前缀）；
 * - 每条过期提案的 `activity_events` / `governance` 游标由 collab ops 单事务落账。
 */
export function expireStaleProposalsWithAudit(
  collab: CollabSqliteEngine,
  auditChain: AuditChainManager,
): ChangeProposal[] {
  const expired = expireStalePendingProposals(collab, PENDING_PROPOSAL_TTL_DAYS);
  if (expired.length > 0) {
    auditChain.appendAndFlush({
      actorUserId: "system",
      actorRole: "system",
      actionId: LIFECYCLE_SWEEP_ACTION_ID,
      riskTier: "L3",
      targetRef: "lifecycle",
      outcome: "ok",
      detailSummary: `生命周期清扫：过期挂起提案 ${expired.length} 条已回收`,
    });
  }
  return expired;
}
