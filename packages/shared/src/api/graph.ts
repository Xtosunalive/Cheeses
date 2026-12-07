import { z } from "zod";
import {
  PropertiesSchema,
  type RelationTypeIdentifier,
  RelationTypeIdentifierSchema,
} from "../entities.js";

// GET /api/graph
export const GraphQuerySchema = z.strictObject({
  center_id: z.string().optional(),
  relation_type: RelationTypeIdentifierSchema.optional(),
});
export type GraphQuery = z.infer<typeof GraphQuerySchema>;

export const GraphNodeEvidencePreviewSchema = z.strictObject({
  document_id: z.string(),
  relative_path: z.string(),
  document_title: z.string().optional(),
  can_open_source: z.boolean().optional(),
  locator: z.string(),
  source_exists: z.boolean(),
});
export type GraphNodeEvidencePreview = z.infer<typeof GraphNodeEvidencePreviewSchema>;

export const GraphNodeSchema = z.strictObject({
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
});
export type GraphNode = z.infer<typeof GraphNodeSchema>;

export const GraphEdgeSchema = z.strictObject({
  id: z.string(),
  source_id: z.string(),
  target_id: z.string(),
  relation_type: RelationTypeIdentifierSchema,
  relation_display_name: z.string(),
  rationale: z.string(),
});
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;

export const GraphResponseSchema = z.strictObject({
  center_id: z.string().nullable(),
  nodes: z.array(GraphNodeSchema),
  edges: z.array(GraphEdgeSchema),
});
export type GraphResponse = z.infer<typeof GraphResponseSchema>;
