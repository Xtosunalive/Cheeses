import type {
  AuthContext,
  BackupRestoreCheckResponse,
  BackupRestoreRunResponse,
} from "@cheeses/shared";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { CommandService } from "../../core/command.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { type BackupExportArtifact, exportBackupArchive } from "./exporter.js";
import { checkBackupArchive, runBackupRestore } from "./restorer.js";

export interface BackupServiceOptions {
  readonly libraryRealDir: string;
  readonly command: CommandService;
  readonly collab: CollabSqliteEngine;
  readonly store: ReadModelStore;
  /** 绑定目标库 ID（ADR-119）：恢复后历史起点按该库写入。 */
  readonly libraryId: string;
  readonly cheesesVersion?: string;
  readonly onAfterRestore?: () => void;
}

/**
 * 整包备份与知识内容集回滚服务门面（VAL-12 / AC-R20-01）。
 */
export class BackupService {
  constructor(private readonly options: BackupServiceOptions) {}

  exportBackup(auth: AuthContext): Promise<BackupExportArtifact> {
    return exportBackupArchive(this.options, auth);
  }

  checkRestore(archiveBytes: Uint8Array, auth: AuthContext): Promise<BackupRestoreCheckResponse> {
    return checkBackupArchive(this.options, archiveBytes, auth);
  }

  runRestore(
    archiveBytes: Uint8Array,
    expectedArchiveSha256: string,
    auth: AuthContext,
  ): Promise<BackupRestoreRunResponse> {
    return runBackupRestore(this.options, archiveBytes, expectedArchiveSha256, auth);
  }
}

export type { BackupExportArtifact };
