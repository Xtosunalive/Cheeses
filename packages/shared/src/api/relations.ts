import { z } from "zod";
import { EvidenceSchema, RelationSchema, RelationTypeSchema } from "../entities.js";

// POST /api/relations
export const CreateRelationRequestSchema = z
  .object({
    source_id: z.string().min(1),
    target_id: z.string().min(1),
    relation_type: RelationTypeSchema,
    rationale: z.string().trim().min(1, "成立依据不能为空"),
    evidence: z.array(EvidenceSchema).optional().default([]),
  })
  .strict();
export type CreateRelationRequest = z.infer<typeof CreateRelationRequestSchema>;

export const CreateRelationResponseSchema = z
  .object({
    relation: RelationSchema,
    ontology_version: z.number().int().min(1),
  })
  .strict();
export type CreateRelationResponse = z.infer<typeof CreateRelationResponseSchema>;

// DELETE /api/relations/:id
export const DeleteRelationResponseSchema = z
  .object({
    deleted: z.literal(true),
    ontology_version: z.number().int().min(1),
  })
  .strict();
export type DeleteRelationResponse = z.infer<typeof DeleteRelationResponseSchema>;
