import { z } from "zod";
import { PendingRelationSchema } from "../ai-proposals.js";
import {
  ConceptSchema,
  EvidenceSchema,
  RelationSchema,
  RelationTypeIdentifierSchema,
} from "../entities.js";

// POST /api/relations
export const CreateRelationRequestSchema = z.strictObject({
  source_id: z.string().min(1),
  target_id: z.string().min(1),
  // 1.0 动态注册类型标识（含自定义 key）；「必须已注册 + ai_candidate」归 VAL-04/VAL-08 写侧校验。
  relation_type: RelationTypeIdentifierSchema,
  rationale: z.string().trim().min(1, "成立依据不能为空"),
  evidence: z.array(EvidenceSchema).optional().default([]),
});
export type CreateRelationRequest = z.infer<typeof CreateRelationRequestSchema>;

export const CreateRelationResponseSchema = z.strictObject({
  relation: RelationSchema,
  ontology_version: z.number().int().min(1),
});
export type CreateRelationResponse = z.infer<typeof CreateRelationResponseSchema>;

// DELETE /api/relations/:id
export const DeleteRelationResponseSchema = z.strictObject({
  deleted: z.literal(true),
  ontology_version: z.number().int().min(1),
});
export type DeleteRelationResponse = z.infer<typeof DeleteRelationResponseSchema>;

// --- M9 / v1.4：AI 待确认候选关系集中审阅与联动确认（契约 07 §2.1/§2.2） ---

export { PendingRelationConfirmRequestSchema } from "./concepts.js";
export type { PendingRelationConfirmRequest } from "./concepts.js";

export const PendingRelationConfirmResponseSchema = z.strictObject({
  relation: RelationSchema,
  confirmed_concepts: z.array(ConceptSchema).optional(),
  ontology_version: z.number().int().min(1),
});
export type PendingRelationConfirmResponse = z.infer<typeof PendingRelationConfirmResponseSchema>;

export const PendingRelationReviewItemSchema = PendingRelationSchema.extend({
  source_ready_to_confirm: z.boolean(),
  target_ready_to_confirm: z.boolean(),
});
export type PendingRelationReviewItem = z.infer<typeof PendingRelationReviewItemSchema>;

export const ListPendingRelationsResponseSchema = z.strictObject({
  items: z.array(PendingRelationReviewItemSchema),
  total: z.number().int().min(0),
});
export type ListPendingRelationsResponse = z.infer<typeof ListPendingRelationsResponseSchema>;

// POST /api/relations/pending/:id/reject（写关系永久驳回指纹 decisions.yaml 并清派生项）
export const PendingRelationRejectResponseSchema = z.strictObject({
  rejected: z.literal(true),
});
export type PendingRelationRejectResponse = z.infer<typeof PendingRelationRejectResponseSchema>;
