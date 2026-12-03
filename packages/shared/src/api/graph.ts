import { z } from "zod";
import { PropertiesSchema, RelationTypeSchema } from "../entities.js";

// GET /api/graph
export const GraphQuerySchema = z
  .object({
    center_id: z.string().optional(),
    relation_type: RelationTypeSchema.optional(),
  })
  .strict();
export type GraphQuery = z.infer<typeof GraphQuerySchema>;

export const GraphNodeEvidencePreviewSchema = z
  .object({
    document_id: z.string(),
    relative_path: z.string(),
    locator: z.string(),
    source_exists: z.boolean(),
  })
  .strict();
export type GraphNodeEvidencePreview = z.infer<typeof GraphNodeEvidencePreviewSchema>;

export const GraphNodeSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    aliases: z.array(z.string()),
    summary: z.string(),
    key_points: z.array(z.string()),
    properties: PropertiesSchema,
    tags: z.array(z.string()),
    note_path: z.string(),
    evidence_count: z.number().int().min(0),
    first_evidence: GraphNodeEvidencePreviewSchema.optional(),
    is_center: z.boolean().optional(),
  })
  .strict();
export type GraphNode = z.infer<typeof GraphNodeSchema>;

export const GraphEdgeSchema = z
  .object({
    id: z.string(),
    source_id: z.string(),
    target_id: z.string(),
    relation_type: RelationTypeSchema,
    relation_display_name: z.string(),
    rationale: z.string(),
  })
  .strict();
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;

export const GraphResponseSchema = z
  .object({
    center_id: z.string().nullable(),
    nodes: z.array(GraphNodeSchema),
    edges: z.array(GraphEdgeSchema),
  })
  .strict();
export type GraphResponse = z.infer<typeof GraphResponseSchema>;
