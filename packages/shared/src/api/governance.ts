import { z } from "zod";
import { ConceptSchema } from "../entities.js";
import {
  ChangeProposalSchema,
  ProposalStatusSchema,
  ProposalTargetKindSchema,
} from "../governance.js";

/**
 * v2.0 M17 变更提案与增量游标轮询 HTTP API 契约（契约 07 §4.2）。
 */

export const CreateChangeProposalRequestSchema = z.strictObject({
  target_kind: ProposalTargetKindSchema,
  target_id: z.string().min(1),
  action_id: z.string().min(1),
  base_file_sha256: z.string().optional().default(""),
  base_snapshot: z.record(z.string(), z.unknown()).optional().default({}),
  patch_payload: z.record(z.string(), z.unknown()),
  conflict_fields: z.array(z.string()).optional().default([]),
  comment: z.string().trim().max(500).optional(),
});
export type CreateChangeProposalRequest = z.infer<typeof CreateChangeProposalRequestSchema>;

export const ReviewProposalRequestSchema = z.strictObject({
  comment: z.string().trim().max(500).optional(),
});
export type ReviewProposalRequest = z.infer<typeof ReviewProposalRequestSchema>;

export const ProposalScopeSchema = z.enum(["mine", "steward_queue"]);
export type ProposalScope = z.infer<typeof ProposalScopeSchema>;

export const ListProposalsQuerySchema = z.strictObject({
  scope: ProposalScopeSchema.optional().default("mine"),
  status: ProposalStatusSchema.optional(),
});
export type ListProposalsQuery = z.infer<typeof ListProposalsQuerySchema>;

export const ListProposalsResponseSchema = z.strictObject({
  items: z.array(ChangeProposalSchema),
  pending_mine_count: z.number().int().min(0),
  pending_steward_count: z.number().int().min(0),
});
export type ListProposalsResponse = z.infer<typeof ListProposalsResponseSchema>;

export const ProposalActionResponseSchema = z.strictObject({
  proposal: ChangeProposalSchema,
  applied_concept: ConceptSchema.optional(),
  file_sha256: z.string().optional(),
  ontology_version: z.number().int().min(1).optional(),
});
export type ProposalActionResponse = z.infer<typeof ProposalActionResponseSchema>;

export const ProposalQueuedResponseSchema = z.strictObject({
  queued: z.literal(true),
  proposal: ChangeProposalSchema,
});
export type ProposalQueuedResponse = z.infer<typeof ProposalQueuedResponseSchema>;

// GET /api/system/changes-since
export const ChangesSinceQuerySchema = z.strictObject({
  cursor: z.coerce.number().int().min(0).optional().default(0),
  limit: z.coerce.number().int().min(1).max(200).optional().default(100),
});
export type ChangesSinceQuery = z.infer<typeof ChangesSinceQuerySchema>;

export const SystemChangeItemSchema = z.strictObject({
  id: z.number().int().min(1),
  family: z.string().min(1),
  entity_id: z.string().min(1),
  updated_at: z.string().min(1),
});
export type SystemChangeItem = z.infer<typeof SystemChangeItemSchema>;

export const ChangesSinceResponseSchema = z.strictObject({
  cursor: z.number().int().min(0),
  latest_cursor: z.number().int().min(0),
  changes: z.array(SystemChangeItemSchema),
});
export type ChangesSinceResponse = z.infer<typeof ChangesSinceResponseSchema>;
