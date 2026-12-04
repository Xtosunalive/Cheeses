import { z } from "zod";
import { EvidenceSchema, RelationSchema, RelationTypeIdentifierSchema } from "../entities.js";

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

// --- M9：AI 待确认候选关系审核（契约 07 §2.1，图谱主画布 0 渲染） ---

export { PendingRelationConfirmRequestSchema } from "./concepts.js";
export type { PendingRelationConfirmRequest } from "./concepts.js";

// POST /api/relations/pending/:id/reject（写关系永久驳回指纹 decisions.yaml 并清派生项）
export const PendingRelationRejectResponseSchema = z.strictObject({
  rejected: z.literal(true),
});
export type PendingRelationRejectResponse = z.infer<typeof PendingRelationRejectResponseSchema>;
