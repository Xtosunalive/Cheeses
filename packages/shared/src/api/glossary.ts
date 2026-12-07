import { z } from "zod";
import { DomainSchema, SourceDocumentSchema } from "../entities.js";
import { DocumentListItemSchema, DocumentTreeNodeSchema } from "./documents.js";

/**
 * v2.0 M16 Glossary 与数据源作者归属契约（ADR-090 / ADR-094）：
 * - `PUT /api/domains/:id/stewards`：指派域维护者（仅 Owner）
 * - `GET /api/domains/:id/assets-tree`：域剪枝关联资产目录树（按作者隔离）
 * - `GET /api/concepts/:id/observability`：概念数据观测指标
 * - `GET /api/concepts/:id/activity`：概念活动信息流
 * - `PATCH /api/documents/:id/author`：未归私有目录的文档作者认领/指派
 */

// PUT /api/domains/:id/stewards
export const PutDomainStewardsRequestSchema = z.strictObject({
  steward_user_ids: z.array(z.string().min(1)),
});
export type PutDomainStewardsRequest = z.infer<typeof PutDomainStewardsRequestSchema>;

export const PutDomainStewardsResponseSchema = z.strictObject({
  domain: DomainSchema,
  ontology_version: z.number().int().min(1),
});
export type PutDomainStewardsResponse = z.infer<typeof PutDomainStewardsResponseSchema>;

// GET /api/domains/:id/assets-tree
export const DomainAssetsTreeResponseSchema = z.strictObject({
  domain_id: z.string().min(1),
  tree: z.array(DocumentTreeNodeSchema),
  items: z.array(DocumentListItemSchema),
  total: z.number().int().min(0),
});
export type DomainAssetsTreeResponse = z.infer<typeof DomainAssetsTreeResponseSchema>;

// GET /api/concepts/:id/observability
export const ConceptDriftStatusSchema = z.enum(["synced", "drifted", "missing", "no_source"]);
export type ConceptDriftStatus = z.infer<typeof ConceptDriftStatusSchema>;

export const ConceptObservabilityResponseSchema = z.strictObject({
  concept_id: z.string().min(1),
  drift_status: ConceptDriftStatusSchema,
  drifted_doc_count: z.number().int().min(0),
  pii_tagged: z.boolean(),
  mcp_accessible: z.boolean(),
  evidence_doc_count: z.number().int().min(0),
  updated_at: z.string().nullable(),
  created_by_user_id: z.string().nullable(),
  updated_by_user_id: z.string().nullable(),
  created_by_display: z.string().nullable(),
  updated_by_display: z.string().nullable(),
});
export type ConceptObservabilityResponse = z.infer<typeof ConceptObservabilityResponseSchema>;

// GET /api/concepts/:id/activity
export const ActivityEventSchema = z.strictObject({
  event_id: z.string().min(1),
  target_kind: z.string().min(1),
  target_id: z.string().min(1),
  actor_user_id: z.string().min(1),
  actor_display: z.string().optional(),
  event_type: z.string().min(1),
  summary: z.string(),
  payload: z.record(z.string(), z.unknown()).default({}),
  created_at: z.string().min(1),
});
export type ActivityEvent = z.infer<typeof ActivityEventSchema>;

export const ConceptActivityResponseSchema = z.strictObject({
  events: z.array(ActivityEventSchema),
});
export type ConceptActivityResponse = z.infer<typeof ConceptActivityResponseSchema>;

// PATCH /api/documents/:id/author
export const PatchDocumentAuthorRequestSchema = z.strictObject({
  author_user_id: z.string().min(1).nullable(),
});
export type PatchDocumentAuthorRequest = z.infer<typeof PatchDocumentAuthorRequestSchema>;

export const PatchDocumentAuthorResponseSchema = z.strictObject({
  document: SourceDocumentSchema,
});
export type PatchDocumentAuthorResponse = z.infer<typeof PatchDocumentAuthorResponseSchema>;
