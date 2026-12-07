import { z } from "zod";

export const BackupManifestFileSchema = z.strictObject({
  relative_path: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().min(0),
});
export type BackupManifestFile = z.infer<typeof BackupManifestFileSchema>;

export const BackupManifestSchema = z.strictObject({
  manifest_version: z.literal("2.0"),
  created_at: z.string().min(1),
  cheeses_version: z.string().min(1),
  collab_schema_version: z.string().min(1),
  files: z.array(BackupManifestFileSchema),
  empty_dirs: z.array(z.string().min(1)),
});
export type BackupManifest = z.infer<typeof BackupManifestSchema>;

export const BackupExportResponseSchema = z.strictObject({
  archive_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  filename: z.string().min(1),
  file_count: z.number().int().min(0),
  empty_dir_count: z.number().int().min(0),
  size_bytes: z.number().int().min(0),
  created_at: z.string().min(1),
});
export type BackupExportResponse = z.infer<typeof BackupExportResponseSchema>;

export const BackupRestoreCheckResponseSchema = z.strictObject({
  archive_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  manifest: BackupManifestSchema,
  summary: z.strictObject({
    files_to_replace: z.number().int().min(0),
    files_to_add: z.number().int().min(0),
    files_to_remove: z.number().int().min(0),
    empty_dirs_count: z.number().int().min(0),
    source_docs_to_restore: z.number().int().min(0),
    source_docs_skipped_existing: z.number().int().min(0),
  }),
  will_revive_disabled_accounts: z.array(z.string()),
  will_revive_revoked_tokens: z.array(z.string()),
});
export type BackupRestoreCheckResponse = z.infer<typeof BackupRestoreCheckResponseSchema>;

export const BackupRestoreRunRequestSchema = z.strictObject({
  archive_sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type BackupRestoreRunRequest = z.infer<typeof BackupRestoreRunRequestSchema>;

export const BackupRestoreRunResponseSchema = z.strictObject({
  restored: z.literal(true),
  archive_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  restored_files: z.number().int().min(0),
  restored_empty_dirs: z.number().int().min(0),
  audit_seq: z.number().int().min(1),
});
export type BackupRestoreRunResponse = z.infer<typeof BackupRestoreRunResponseSchema>;
