import {
  type AuthContext,
  type BackupExportResponse,
  CheesesError,
  isOwnerAuth,
} from "@cheeses/shared";
import { exportBackupToTempArchive, readAndCleanupTempArchive } from "../../core/backup-fs.js";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { CommandService } from "../../core/command.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { buildBackupExportResponse } from "./manifest.js";

export interface BackupExporterDeps {
  readonly libraryRealDir: string;
  readonly command: CommandService;
  readonly collab: CollabSqliteEngine;
  readonly store: ReadModelStore;
  readonly cheesesVersion?: string;
}

export interface BackupExportArtifact {
  readonly archiveBuffer: Buffer;
  readonly response: BackupExportResponse;
}

export async function exportBackupArchive(
  deps: BackupExporterDeps,
  auth: AuthContext,
): Promise<BackupExportArtifact> {
  if (!isOwnerAuth(auth)) {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "仅系统所有者（Owner）可执行整包备份导出。");
  }

  return deps.command.runExclusive(
    async () => {
      const managedSourceRelPaths = deps.store
        .listDocuments()
        .filter((item) => !item.document.excluded_by_blacklist)
        .map((item) => item.document.relative_path);

      const exported = await exportBackupToTempArchive({
        libraryRealDir: deps.libraryRealDir,
        collab: deps.collab,
        cheesesVersion: deps.cheesesVersion ?? "2.0.0",
        managedSourceRelPaths,
      });

      const archiveBuffer = readAndCleanupTempArchive(exported.archivePath);
      const response = buildBackupExportResponse({
        archiveSha256: exported.archiveSha256,
        manifest: exported.manifest,
        sizeBytes: exported.sizeBytes,
      });
      return { archiveBuffer, response };
    },
    auth,
    {
      actionId: "backup.export",
      riskTier: "L3",
      targetRef: "library",
    },
  );
}
