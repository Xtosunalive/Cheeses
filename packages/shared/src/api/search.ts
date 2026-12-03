import { z } from "zod";
import { CertificationSchema } from "../entities.js";

/**
 * M4 contracts for the global floating ⌘K aggregate search (contract 07 §2.2) and the
 * FTS5 reverse wakeup of historical document fragments (AC-R4-05). Both are read-only
 * queries served from the derived SQLite/FTS5 index — never from the YAML/Markdown truth.
 */

/** Canonical evidence locator format, e.g. "L5" / "L20" (contract 06 §五). */
const LocatorSchema = z.string().regex(/^L\d+$/, "行号定位格式应为 L<数字>（如 L5）");

// GET /api/search?q=&limit=
export const SearchQuerySchema = z
  .object({
    q: z.string().trim().min(1, "搜索关键词不能为空"),
    limit: z.coerce
      .number()
      .int()
      .min(1, "limit 不能小于 1")
      .max(50, "limit 不能大于 50")
      .optional()
      .default(20),
  })
  .strict();
export type SearchQuery = z.infer<typeof SearchQuerySchema>;

const SearchMatchFieldSchema = z.enum([
  "name",
  "alias",
  "summary",
  "key_points",
  "tag",
  "property",
]);

export const SearchConceptHitSchema = z
  .object({
    id: z.string().min(1),
    pending_key: z.string().min(1).optional(),
    name: z.string().min(1),
    aliases: z.array(z.string()),
    certification: CertificationSchema,
    summary: z.string(),
    snippet: z.string(),
    match_field: SearchMatchFieldSchema,
    note_path: z.string(),
  })
  .strict();
export type SearchConceptHit = z.infer<typeof SearchConceptHitSchema>;

export const SearchDocumentHitSchema = z
  .object({
    id: z.string().min(1),
    source_root: z.string().min(1),
    relative_path: z.string().min(1),
    title: z.string(),
    snippet: z.string(),
    locator: LocatorSchema.optional(),
  })
  .strict();
export type SearchDocumentHit = z.infer<typeof SearchDocumentHitSchema>;

export const SearchResponseSchema = z
  .object({
    concepts: z.array(SearchConceptHitSchema),
    documents: z.array(SearchDocumentHitSchema),
  })
  .strict();
export type SearchResponse = z.infer<typeof SearchResponseSchema>;

// GET /api/concepts/:id/wakeup
export const WakeupSuggestionSchema = z
  .object({
    document_id: z.string().min(1),
    source_root: z.string().min(1),
    relative_path: z.string().min(1),
    title: z.string(),
    locator: LocatorSchema,
    excerpt: z.string(),
  })
  .strict();
export type WakeupSuggestion = z.infer<typeof WakeupSuggestionSchema>;

export const ConceptWakeupResponseSchema = z
  .object({
    concept_id: z.string().min(1),
    name: z.string().min(1),
    suggestions: z.array(WakeupSuggestionSchema),
  })
  .strict();
export type ConceptWakeupResponse = z.infer<typeof ConceptWakeupResponseSchema>;
