import type { BackupExportResponse, BackupManifest } from "@cheeses/shared";

function buildBackupFilename(createdAt: string): string {
  const safeStamp = createdAt.replace(/[:.]/g, "-").slice(0, 19);
  return `cheeses-backup-${safeStamp}.tar.gz`;
}

export function buildBackupExportResponse(params: {
  readonly archiveSha256: string;
  readonly manifest: BackupManifest;
  readonly sizeBytes: number;
}): BackupExportResponse {
  return {
    archive_sha256: params.archiveSha256,
    filename: buildBackupFilename(params.manifest.created_at),
    file_count: params.manifest.files.length,
    empty_dir_count: params.manifest.empty_dirs.length,
    size_bytes: params.sizeBytes,
    created_at: params.manifest.created_at,
  };
}
