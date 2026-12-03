import { z } from "zod";
import {
  DocumentSyncStatusSchema,
  SourceDocumentSchema,
  WikilinkOccurrenceSchema,
} from "../entities.js";

// POST /api/documents/register (legacy 0.1 entry, deprecated at M5 per ADR-039)
export const RegisterDocumentRequestSchema = z
  .object({
    relative_path: z.string().trim().min(1, "相对路径不能为空"),
  })
  .strict();
export type RegisterDocumentRequest = z.infer<typeof RegisterDocumentRequestSchema>;

export const RegisterDocumentResponseSchema = z
  .object({
    document: SourceDocumentSchema,
    newly_discovered_pending_count: z.number().int().min(0),
  })
  .strict();
export type RegisterDocumentResponse = z.infer<typeof RegisterDocumentResponseSchema>;

// POST /api/documents/:id/acknowledge
export const AcknowledgeDocumentResponseSchema = z
  .object({
    document: SourceDocumentSchema,
  })
  .strict();
export type AcknowledgeDocumentResponse = z.infer<typeof AcknowledgeDocumentResponseSchema>;

// GET /api/documents & GET /api/documents/:id
export const ListDocumentsQuerySchema = z
  .object({
    drifted_only: z.union([z.boolean(), z.enum(["true", "false"])]).optional(),
    q: z.string().optional(),
  })
  .strict();
export type ListDocumentsQuery = z.infer<typeof ListDocumentsQuerySchema>;

export interface DocumentTreeNode {
  name: string;
  path: string;
  kind: "dir" | "file";
  document_id?: string;
  status?: "synced" | "drifted";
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
      children: z.array(DocumentTreeNodeSchema).optional(),
    })
    .strict(),
);

export const DocumentListItemSchema = SourceDocumentSchema.extend({
  concepts_count: z.number().int().min(0),
  pending_count: z.number().int().min(0),
}).strict();
export type DocumentListItem = z.infer<typeof DocumentListItemSchema>;

export const ListDocumentsResponseSchema = z
  .object({
    items: z.array(DocumentListItemSchema),
    tree: z.array(DocumentTreeNodeSchema),
    total: z.number().int().min(0),
    drifted_count: z.number().int().min(0),
  })
  .strict();
export type ListDocumentsResponse = z.infer<typeof ListDocumentsResponseSchema>;

export const DocumentMentionedConceptSchema = z
  .object({
    kind: z.enum(["certified", "pending"]),
    id: z.string().optional(),
    pending_key: z.string().optional(),
    name: z.string(),
    locator: z.string(),
    excerpt: z.string(),
    lines: z.array(z.number().int().positive()).optional(),
    matched_targets: z.array(z.string()).optional(),
    match_source: z.enum(["wikilink", "evidence"]).optional(),
    evidence_lines: z.array(z.number().int().positive()).optional(),
  })
  .strict();
export type DocumentMentionedConcept = z.infer<typeof DocumentMentionedConceptSchema>;

export const DocumentDetailResponseSchema = z
  .object({
    document: SourceDocumentSchema,
    content_markdown: z.string(),
    wikilinks: z.array(WikilinkOccurrenceSchema),
    mentioned_concepts: z.array(DocumentMentionedConceptSchema),
    source_tags: z.array(z.string()).optional(),
  })
  .strict();
export type DocumentDetailResponse = z.infer<typeof DocumentDetailResponseSchema>;
