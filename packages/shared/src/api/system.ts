import { z } from "zod";
import { FormatErrorSchema, RelationTypeSchema } from "../entities.js";
import { SyncLogEntrySchema } from "./settings.js";

// --- Shared sub-schemas for library scan & rebuild responses ---

export const AutoCleanedRelationSchema = z
  .object({
    id: z.string(),
    source_id: z.string(),
    target_id: z.string(),
    relation_type: RelationTypeSchema,
    reason: z.string(),
  })
  .strict();
export type AutoCleanedRelation = z.infer<typeof AutoCleanedRelationSchema>;

export const AutoMovedDocumentSchema = z
  .object({
    from_path: z.string(),
    to_path: z.string(),
  })
  .strict();
export type AutoMovedDocument = z.infer<typeof AutoMovedDocumentSchema>;

export const InvalidConceptSummarySchema = z
  .object({
    id: z.string().optional(),
    note_path: z.string(),
    name: z.string().optional(),
    error: FormatErrorSchema,
  })
  .strict();
export type InvalidConceptSummary = z.infer<typeof InvalidConceptSummarySchema>;

// POST /api/library/scan
export const ScanLibraryResponseSchema = z
  .object({
    scanned_docs: z.number().int().min(0),
    drifted_count: z.number().int().min(0),
    auto_removed_docs: z.array(z.string()),
    auto_removed_concepts: z.array(z.string()),
    auto_moved_docs: z.array(AutoMovedDocumentSchema),
    auto_cleaned_relations: z.array(AutoCleanedRelationSchema),
    invalid_concepts: z.array(InvalidConceptSummarySchema),
    pending_count: z.number().int().min(0),
  })
  .strict();
export type ScanLibraryResponse = z.infer<typeof ScanLibraryResponseSchema>;

// POST /api/library/rebuild-index
export const RebuildIndexResponseSchema = z
  .object({
    concepts_count: z.number().int().min(0),
    relations_count: z.number().int().min(0),
    documents_count: z.number().int().min(0),
    auto_removed_concepts: z.array(z.string()),
    auto_cleaned_relations: z.array(AutoCleanedRelationSchema),
    ontology_version: z.number().int().min(1),
  })
  .strict();
export type RebuildIndexResponse = z.infer<typeof RebuildIndexResponseSchema>;

// GET /api/system/status
export const SystemStatusCountsSchema = z
  .object({
    docs: z.number().int().min(0),
    drifted_docs: z.number().int().min(0),
    concepts: z.number().int().min(0),
    pending_concepts: z.number().int().min(0),
    invalid_concepts: z.number().int().min(0),
    relations: z.number().int().min(0),
  })
  .strict();
export type SystemStatusCounts = z.infer<typeof SystemStatusCountsSchema>;

// M5（contract 07 §2.2）：`last_scanned_at` 移除，改用 `last_synced_at`（同步胶囊语义）；
// `git_available` 在 0.2 恒为 false，为 1.1+ simple-git 异步防风暴提交预留接缝；
// `recent_sync_events` 复用 sync_logs 最近流水（单源落点：api/settings.ts）。
export const SystemStatusResponseSchema = z
  .object({
    library_name: z.string(),
    ontology_version: z.number().int().min(1),
    last_synced_at: z.string().nullable(),
    watcher_enabled: z.boolean(),
    git_available: z.boolean(),
    counts: SystemStatusCountsSchema,
    recent_sync_events: z.array(SyncLogEntrySchema),
    load_error: z.string().nullable(),
  })
  .strict();
export type SystemStatusResponse = z.infer<typeof SystemStatusResponseSchema>;
