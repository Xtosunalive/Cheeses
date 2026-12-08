import crypto from "node:crypto";
import type {
  ChangeProposal,
  ProposalStatus,
  ProposalTargetKind,
  RiskTier,
  SystemChangeItem,
} from "@cheeses/shared";
import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";

function safeJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string" || raw.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function safeJsonStringArray(raw: unknown): string[] {
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function mapProposalRow(row: Record<string, unknown>): ChangeProposal {
  const reviewerId =
    typeof row.reviewer_user_id === "string" && row.reviewer_user_id.length > 0
      ? row.reviewer_user_id
      : null;
  const resolvedAt =
    typeof row.resolved_at === "string" && row.resolved_at.length > 0 ? row.resolved_at : null;
  return {
    proposal_id: String(row.proposal_id),
    target_kind: String(row.target_kind) as ProposalTargetKind,
    target_id: String(row.target_id),
    action_id: String(row.action_id),
    risk_tier: String(row.risk_tier) as RiskTier,
    submitter_user_id: String(row.submitter_user_id),
    ...(typeof row.submitter_name === "string" && row.submitter_name.length > 0
      ? { submitter_name: row.submitter_name }
      : {}),
    assignee_steward_ids: safeJsonStringArray(row.assignee_steward_ids_json),
    base_file_sha256: String(row.base_file_sha256 ?? ""),
    base_snapshot: safeJsonObject(row.base_snapshot_json),
    patch_payload: safeJsonObject(row.patch_payload_json),
    conflict_fields: safeJsonStringArray(row.conflict_fields_json),
    status: String(row.status) as ProposalStatus,
    reviewer_user_id: reviewerId,
    ...(typeof row.reviewer_name === "string" && row.reviewer_name.length > 0
      ? { reviewer_name: row.reviewer_name }
      : {}),
    review_comment: String(row.review_comment ?? ""),
    created_at: String(row.created_at),
    resolved_at: resolvedAt,
  };
}

export interface InsertChangeProposalInput {
  readonly proposalId?: string;
  readonly targetKind: ProposalTargetKind;
  readonly targetId: string;
  readonly actionId: string;
  readonly riskTier: RiskTier;
  readonly submitterUserId: string;
  readonly assigneeStewardIds: readonly string[];
  readonly baseFileSha256?: string;
  readonly baseSnapshot?: Record<string, unknown>;
  readonly patchPayload: Record<string, unknown>;
  readonly conflictFields?: readonly string[];
  readonly reviewComment?: string;
  readonly createdAt?: string;
}

export function insertChangeProposal(
  collab: CollabSqliteEngine,
  input: InsertChangeProposalInput,
): ChangeProposal {
  const proposalId = input.proposalId ?? crypto.randomUUID();
  const createdAt = input.createdAt ?? new Date().toISOString();
  collab.db
    .prepare(
      `INSERT INTO change_proposals (
         proposal_id, target_kind, target_id, action_id, risk_tier, submitter_user_id,
         assignee_steward_ids_json, base_file_sha256, base_snapshot_json, patch_payload_json,
         conflict_fields_json, status, review_comment, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
    .run(
      proposalId,
      input.targetKind,
      input.targetId,
      input.actionId,
      input.riskTier,
      input.submitterUserId,
      JSON.stringify(input.assigneeStewardIds),
      input.baseFileSha256 ?? "",
      JSON.stringify(input.baseSnapshot ?? {}),
      JSON.stringify(input.patchPayload),
      JSON.stringify(input.conflictFields ?? []),
      input.reviewComment ?? "",
      createdAt,
    );
  return getChangeProposalById(collab, proposalId)!;
}

export function getChangeProposalById(
  collab: CollabSqliteEngine,
  proposalId: string,
): ChangeProposal | null {
  const row = collab.db
    .prepare(
      `SELECT p.*, su.name AS submitter_name, ru.name AS reviewer_name
       FROM change_proposals p
       LEFT JOIN org_users su ON su.user_id = p.submitter_user_id
       LEFT JOIN org_users ru ON ru.user_id = p.reviewer_user_id
       WHERE p.proposal_id = ?`,
    )
    .get(proposalId) as Record<string, unknown> | undefined;
  return row ? mapProposalRow(row) : null;
}

export function listChangeProposals(
  collab: CollabSqliteEngine,
  options: {
    readonly scope: "mine" | "steward_queue";
    readonly userId: string;
    readonly isOwner?: boolean;
    readonly status?: ProposalStatus;
  },
): ChangeProposal[] {
  const rows = collab.db
    .prepare(
      `SELECT p.*, su.name AS submitter_name, ru.name AS reviewer_name
       FROM change_proposals p
       LEFT JOIN org_users su ON su.user_id = p.submitter_user_id
       LEFT JOIN org_users ru ON ru.user_id = p.reviewer_user_id
       ${options.status ? "WHERE p.status = ?" : ""}
       ORDER BY p.created_at DESC`,
    )
    .all(...(options.status ? [options.status] : [])) as Array<Record<string, unknown>>;

  return rows.map(mapProposalRow).filter((p) => {
    if (options.scope === "mine") {
      return p.submitter_user_id === options.userId;
    }
    return options.isOwner === true || p.assignee_steward_ids.includes(options.userId);
  });
}

/**
 * v2.1 M19（ARE `DRAFT_LIFECYCLE`，契约 06 §5.6）：挂起申请过期判定（零 DDL——复用
 * TEXT `status` 列扩 `'expired'`）。单事务内把 `created_at` 超过 TTL 天数的
 * `pending` 提案置 `status='expired'` 并补 `resolved_at`，逐条写 `activity_events`
 *（`actor="system"`，`event_type="proposal.expired"`），返回过期提案实体供调用方入哈希审计链。
 * 终态（approved/rejected/withdrawn/superseded/expired）一律不回收。
 */
export function expireStalePendingProposals(
  collab: CollabSqliteEngine,
  ttlDays: number,
): ChangeProposal[] {
  const expireTx = collab.db.transaction((): ChangeProposal[] => {
    const staleRows = collab.db
      .prepare(
        `SELECT proposal_id FROM change_proposals
         WHERE status = 'pending'
           AND created_at < datetime('now', '-' || ? || ' days')
         ORDER BY created_at ASC`,
      )
      .all(ttlDays) as Array<{ proposal_id: string }>;
    if (staleRows.length === 0) {
      return [];
    }
    const now = new Date().toISOString();
    const expired: ChangeProposal[] = [];
    for (const row of staleRows) {
      const result = collab.db
        .prepare(
          `UPDATE change_proposals
           SET status = 'expired', resolved_at = ?
           WHERE proposal_id = ? AND status = 'pending'`,
        )
        .run(now, row.proposal_id);
      if (result.changes !== 1) {
        continue;
      }
      const proposal = getChangeProposalById(collab, row.proposal_id);
      if (!proposal) {
        continue;
      }
      collab.recordActivityEvent({
        eventId: crypto.randomUUID(),
        targetKind: proposal.target_kind,
        targetId: proposal.target_id,
        actorUserId: "system",
        eventType: "proposal.expired",
        summary: `挂起变更申请超过 ${ttlDays} 天未审阅，已自动过期`,
        payloadJson: JSON.stringify({ proposal_id: proposal.proposal_id }),
        createdAt: now,
      });
      // 与 commitGovernanceTx 同族游标：过期属提案状态变更，跨端 changes-since 轮询可见。
      collab.recordSystemChangeCursor({
        family: "governance",
        entityId: proposal.proposal_id,
        updatedAt: now,
      });
      expired.push(proposal);
    }
    return expired;
  });
  return expireTx();
}

export function updateChangeProposalStatus(
  collab: CollabSqliteEngine,
  input: {
    readonly proposalId: string;
    readonly status: ProposalStatus;
    readonly reviewerUserId?: string | null;
    readonly reviewComment?: string;
    readonly resolvedAt?: string | null;
  },
): ChangeProposal | null {
  const resolvedAt = input.resolvedAt ?? new Date().toISOString();
  collab.db
    .prepare(
      `UPDATE change_proposals
       SET status = ?, reviewer_user_id = ?, review_comment = ?, resolved_at = ?
       WHERE proposal_id = ?`,
    )
    .run(
      input.status,
      input.reviewerUserId ?? null,
      input.reviewComment ?? "",
      resolvedAt,
      input.proposalId,
    );
  return getChangeProposalById(collab, input.proposalId);
}

/**
 * 原子抢占 pending 提案进入 approving 态（Sweep #1 防并发双批准）：
 * 利用 SQLite 单句 WHERE status = 'pending' 保证同一提案至多只有一个审批请求能进入执行阶段。
 */
export function claimPendingProposalForApprove(
  collab: CollabSqliteEngine,
  proposalId: string,
  reviewerUserId: string,
): boolean {
  const result = collab.db
    .prepare(
      `UPDATE change_proposals
       SET status = 'approving', reviewer_user_id = ?
       WHERE proposal_id = ? AND status = 'pending'`,
    )
    .run(reviewerUserId, proposalId);
  return result.changes === 1;
}

export function releaseClaimedProposal(collab: CollabSqliteEngine, proposalId: string): void {
  collab.db
    .prepare(
      `UPDATE change_proposals
       SET status = 'pending', reviewer_user_id = NULL
       WHERE proposal_id = ? AND status = 'approving'`,
    )
    .run(proposalId);
}

export function getLatestSystemChangeCursor(collab: CollabSqliteEngine): number {
  const row = collab.db
    .prepare("SELECT COALESCE(MAX(id), 0) AS latest FROM system_change_cursors")
    .get() as { latest: number };
  return Number(row.latest ?? 0);
}

export function listSystemChangesSince(
  collab: CollabSqliteEngine,
  cursor: number,
  limit = 100,
): SystemChangeItem[] {
  const rows = collab.db
    .prepare(
      `SELECT id, family, entity_id, updated_at
       FROM system_change_cursors
       WHERE id > ?
       ORDER BY id ASC
       LIMIT ?`,
    )
    .all(cursor, limit) as Array<{
    id: number;
    family: string;
    entity_id: string;
    updated_at: string;
  }>;
  return rows.map((r) => ({
    id: Number(r.id),
    family: String(r.family),
    entity_id: String(r.entity_id),
    updated_at: String(r.updated_at),
  }));
}
