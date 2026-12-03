import { z } from "zod";
import {
  DocumentSyncStatusSchema,
  SourceDocumentSchema,
  WikilinkOccurrenceSchema,
} from "../entities.js";

// POST /api/documents/:id/acknowledge
export const AcknowledgeDocumentResponseSchema = z
  .object({
    document: SourceDocumentSchema,
  })
  .strict();
export type AcknowledgeDocumentResponse = z.infer<typeof AcknowledgeDocumentResponseSchema>;

// GET /api/documents/tree (contract 07 §2.2: 文档源 → 目录 → .md 三层钻取树)
// ADR-039：旧 GET /api/documents 平铺列表接口与 POST /api/documents/register 已于 M5 废除，
// 由本 tree 接口与实时监听取代（零兼容层，铁律 6）。
export const DocumentsTreeQuerySchema = z
  .object({
    source_root: z.string().optional(),
    dir_path: z.string().optional(),
    drifted_only: z.union([z.boolean(), z.enum(["true", "false"])]).optional(),
    include_blacklisted: z.union([z.boolean(), z.enum(["true", "false"])]).optional(),
    q: z.string().optional(),
  })
  .strict();
export type DocumentsTreeQuery = z.infer<typeof DocumentsTreeQuerySchema>;

export interface DocumentTreeNode {
  name: string;
  path: string;
  kind: "dir" | "file";
  document_id?: string;
  status?: "synced" | "drifted";
  /** 是否命中目录黑名单（ontology.yaml#ignore_paths），供前端 Dropdown 态与图标。 */
  blacklisted?: boolean;
  /** 实际命中的黑名单规则前缀（嵌套子目录继承父目录规则时用于精确移除，避免 404）。 */
  blacklist_rule_prefix?: string;
  children?: DocumentTreeNode[];
}

export const DocumentTreeNodeSchema: z.ZodType<DocumentTreeNode> = z.lazy(() =>
  z
    .object({
      name: z.string(),
      path: z.string(),
      kind: z.enum(["dir", "file"]),
      document_id: z.string().optional(),
      status: DocumentSyncStatusSchema.optional(),
      blacklisted: z.boolean().optional(),
      blacklist_rule_prefix: z.string().optional(),
      children: z.array(DocumentTreeNodeSchema).optional(),
    })
    .strict(),
);

export const DocumentListItemSchema = SourceDocumentSchema.extend({
  concepts_count: z.number().int().min(0),
  pending_count: z.number().int().min(0),
}).strict();
export type DocumentListItem = z.infer<typeof DocumentListItemSchema>;

export const DocumentsTreeResponseSchema = z
  .object({
    tree: z.array(DocumentTreeNodeSchema),
    items: z.array(DocumentListItemSchema),
    total: z.number().int().min(0),
    drifted_count: z.number().int().min(0),
  })
  .strict();
export type DocumentsTreeResponse = z.infer<typeof DocumentsTreeResponseSchema>;

export const DocumentMentionedConceptSchema = z
  .object({
    kind: z.enum(["certified", "pending"]),
    id: z.string().optional(),
    pending_key: z.string().optional(),
    name: z.string(),
    summary: z.string().optional(),
    locator: z.string(),
    excerpt: z.string(),
    lines: z.array(z.number().int().positive()).optional(),
    matched_targets: z.array(z.string()).optional(),
    match_source: z.enum(["wikilink", "evidence"]).optional(),
    evidence_lines: z.array(z.number().int().positive()).optional(),
  })
  .strict();
export type DocumentMentionedConcept = z.infer<typeof DocumentMentionedConceptSchema>;

const DocumentLineBindingSchema = z
  .object({
    kind: z.enum(["certified", "pending"]),
    concept_id: z.string().optional(),
    pending_key: z.string().optional(),
    name: z.string(),
    summary: z.string().optional(),
    match_source: z.enum(["wikilink", "evidence"]),
    matched_terms: z.array(z.string()),
  })
  .strict();
export type DocumentLineBinding = z.infer<typeof DocumentLineBindingSchema>;

const DocumentAmbiguousCandidateSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    summary: z.string(),
  })
  .strict();

const DocumentAmbiguousWikilinkSchema = z
  .object({
    line: z.number().int().positive(),
    target: z.string().min(1),
    candidates: z.array(DocumentAmbiguousCandidateSchema).min(2),
  })
  .strict();
export type DocumentAmbiguousWikilink = z.infer<typeof DocumentAmbiguousWikilinkSchema>;

export const DocumentDetailResponseSchema = z
  .object({
    document: SourceDocumentSchema,
    content_markdown: z.string(),
    wikilinks: z.array(WikilinkOccurrenceSchema),
    mentioned_concepts: z.array(DocumentMentionedConceptSchema),
    line_bindings: z.record(z.string(), z.array(DocumentLineBindingSchema)).optional(),
    ambiguous_wikilinks: z.array(DocumentAmbiguousWikilinkSchema).optional(),
    source_tags: z.array(z.string()).optional(),
  })
  .strict();
export type DocumentDetailResponse = z.infer<typeof DocumentDetailResponseSchema>;
