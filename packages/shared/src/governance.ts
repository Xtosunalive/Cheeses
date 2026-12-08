import { z } from "zod";
import { RiskTierSchema } from "./audit-chain.js";

/**
 * v2.0 M17 协同治理与变更提案核心实体契约（ADR-088 / ADR-091 / 契约 06 §6.1）。
 */

export const ProposalStatusSchema = z.enum([
  "pending",
  "approved",
  "rejected",
  "superseded",
  "withdrawn",
  // v2.1 M19（ARE DRAFT_LIFECYCLE / ADR-099，契约 06 §5.6）：挂起申请超过最大存活期自动过期。
  "expired",
]);
export type ProposalStatus = z.infer<typeof ProposalStatusSchema>;

export const ProposalTargetKindSchema = z.enum(["concept", "relation", "cluster"]);
export type ProposalTargetKind = z.infer<typeof ProposalTargetKindSchema>;

export const MergeConflictDetailSchema = z.strictObject({
  conflict_fields: z.array(z.string().min(1)),
  base_file_sha256: z.string(),
  current_file_sha256: z.string(),
  reason: z.string().min(1),
});
export type MergeConflictDetail = z.infer<typeof MergeConflictDetailSchema>;

export const ChangeProposalSchema = z.strictObject({
  proposal_id: z.string().min(1),
  target_kind: ProposalTargetKindSchema,
  target_id: z.string().min(1),
  action_id: z.string().min(1),
  risk_tier: RiskTierSchema,
  submitter_user_id: z.string().min(1),
  submitter_name: z.string().optional(),
  assignee_steward_ids: z.array(z.string().min(1)),
  base_file_sha256: z.string(),
  base_snapshot: z.record(z.string(), z.unknown()).default({}),
  patch_payload: z.record(z.string(), z.unknown()).default({}),
  conflict_fields: z.array(z.string()).default([]),
  status: ProposalStatusSchema,
  reviewer_user_id: z.string().min(1).nullable().optional(),
  reviewer_name: z.string().optional(),
  review_comment: z.string().default(""),
  created_at: z.string().min(1),
  resolved_at: z.string().min(1).nullable().optional(),
});
export type ChangeProposal = z.infer<typeof ChangeProposalSchema>;
