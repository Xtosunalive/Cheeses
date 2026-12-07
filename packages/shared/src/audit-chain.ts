import { z } from "zod";

export const RiskTierSchema = z.enum(["L1", "L2", "L3"]);
export type RiskTier = z.infer<typeof RiskTierSchema>;

export const HashAuditEntrySchema = z.strictObject({
  seq: z.number().int().min(1),
  prev_hash: z.string().min(1),
  entry_hash: z.string().min(1),
  actor_user_id: z.string().min(1),
  actor_role: z.string().min(1),
  action_id: z.string().min(1),
  risk_tier: RiskTierSchema,
  target_ref: z.string(),
  outcome: z.string().min(1),
  detail_summary: z.string(),
  created_at: z.string().min(1),
});
export type HashAuditEntry = z.infer<typeof HashAuditEntrySchema>;

export const AuditChainVerifyResponseSchema = z.strictObject({
  valid: z.boolean(),
  total_entries: z.number().int().min(0),
  head_seq: z.number().int().min(0),
  head_hash: z.string(),
  anchor_seq: z.number().int().min(0).nullable(),
  anchor_hash: z.string().nullable(),
  broken_seq: z.number().int().min(1).nullable(),
  reason: z.string().optional(),
});
export type AuditChainVerifyResponse = z.infer<typeof AuditChainVerifyResponseSchema>;
