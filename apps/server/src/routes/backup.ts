import { API_PATHS, BackupRestoreRunRequestSchema, CheesesError } from "@cheeses/shared";
import { Hono } from "hono";
import type { BackupService } from "../domains/backup/index.js";
import type { AppEnv } from "./helpers.js";
import { requireOwner } from "./middleware/auth.js";

const DEFAULT_BACKUP_MAX_BYTES = 512 * 1024 * 1024;

function resolveBackupMaxBytes(): number {
  const raw = process.env.CHEESES_BACKUP_MAX_BYTES?.trim();
  if (!raw) return DEFAULT_BACKUP_MAX_BYTES;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_BACKUP_MAX_BYTES;
}

function assertUploadWithinLimit(byteLength: number, maxBytes: number): void {
  if (byteLength > maxBytes) {
    throw new CheesesError(422, "BACKUP_INVALID", "备份归档超出允许的最大体积上限。", {
      remediation: "请确认上传文件合法，或通过 CHEESES_BACKUP_MAX_BYTES 调高上限后重试。",
    });
  }
}

async function extractUploadPayload(c: {
  req: {
    header(name: string): string | undefined;
    query(name: string): string | undefined;
    formData(): Promise<FormData>;
    arrayBuffer(): Promise<ArrayBuffer>;
  };
}): Promise<{ bytes: Uint8Array; archiveSha256?: string }> {
  const maxBytes = resolveBackupMaxBytes();
  const contentLength = Number(c.req.header("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    assertUploadWithinLimit(contentLength, maxBytes);
  }
  const contentType = c.req.header("content-type")?.toLowerCase() ?? "";
  if (contentType.includes("multipart/form-data")) {
    const form = await c.req.formData();
    const file = form.get("file");
    if (!file || typeof file === "string") {
      throw new CheesesError(422, "BACKUP_INVALID", "请在表单中上传 file 备份归档文件。");
    }
    assertUploadWithinLimit(file.size, maxBytes);
    const bytes = new Uint8Array(await file.arrayBuffer());
    assertUploadWithinLimit(bytes.byteLength, maxBytes);
    const shaField = form.get("archive_sha256");
    const archiveSha256 =
      typeof shaField === "string" && shaField.trim().length > 0
        ? shaField.trim()
        : c.req.query("archive_sha256")?.trim();
    return { bytes, archiveSha256 };
  }
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  assertUploadWithinLimit(bytes.byteLength, maxBytes);
  const archiveSha256 =
    c.req.query("archive_sha256")?.trim() || c.req.header("x-archive-sha256")?.trim();
  return { bytes, archiveSha256 };
}

/**
 * 整包备份与知识内容集回滚路由（契约 07 §4.2 / VAL-12 / Rule 8b-1）。
 */
export function createBackupRoutes(backupService: BackupService) {
  return new Hono<AppEnv>()
    .post(API_PATHS.BACKUP_EXPORT, async (c) => {
      const auth = requireOwner(c.get("auth"));
      const { archiveBuffer, response } = await backupService.exportBackup(auth);
      return new Response(new Uint8Array(archiveBuffer), {
        status: 200,
        headers: {
          "Content-Type": "application/gzip",
          "Content-Disposition": `attachment; filename="${response.filename}"`,
          "X-Archive-Sha256": response.archive_sha256,
          "X-Backup-File-Count": String(response.file_count),
          "X-Backup-Empty-Dir-Count": String(response.empty_dir_count),
        },
      });
    })
    .post(API_PATHS.BACKUP_RESTORE_CHECK, async (c) => {
      const auth = requireOwner(c.get("auth"));
      const { bytes } = await extractUploadPayload(c);
      const result = await backupService.checkRestore(bytes, auth);
      return c.json(result, 200);
    })
    .post(API_PATHS.BACKUP_RESTORE_RUN, async (c) => {
      const auth = requireOwner(c.get("auth"));
      const { bytes, archiveSha256 } = await extractUploadPayload(c);
      const parsed = BackupRestoreRunRequestSchema.parse({ archive_sha256: archiveSha256 });
      const result = await backupService.runRestore(bytes, parsed.archive_sha256, auth);
      return c.json(result, 200);
    });
}
