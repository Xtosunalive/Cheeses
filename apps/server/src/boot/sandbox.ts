import fs from "node:fs";
import path from "node:path";
import {
  CheesesError,
  EXCLUDED_SOURCE_TOP_DIRS,
  detectUnsafeRelPathReason,
  normalizePosixRelPath,
  toPosixPath,
} from "@cheeses/shared";

const EXCLUDED_TOP_DIR_SET = new Set<string>(EXCLUDED_SOURCE_TOP_DIRS.map((d) => d.toLowerCase()));

/**
 * Normalizes a relative path into clean POSIX format without leading "./" or trailing "/".
 */
function normalizeRelPath(rawRelPath: string): string {
  if (rawRelPath.includes("\0")) {
    throw new CheesesError(403, "PATH_FORBIDDEN", "路径包含非法空字节。", {
      remediation: "请提供合法的知识库内相对路径。",
    });
  }
  return normalizePosixRelPath(rawRelPath);
}

/**
 * Strictly excludes product directories (`concepts/`, `ontology/`), system dirs
 * (`.git/`, `.obsidian/`, `.cheeses/`), ANY dot-prefixed hidden directory/file segment,
 * traversal segments (`..`), and Windows adversarial paths from SourceDocument registration/scanning (EC-05).
 */
export function isExcludedSourceRelPath(rawRelPath: string): boolean {
  if (detectUnsafeRelPathReason(rawRelPath) !== null) {
    return true;
  }
  const normalized = normalizePosixRelPath(rawRelPath);
  if (!normalized || normalized.startsWith("/")) {
    return true;
  }

  const segments = normalized.split("/").filter((s) => s.length > 0);
  if (segments.length === 0) {
    return true;
  }

  const first = segments[0]!;
  if (EXCLUDED_TOP_DIR_SET.has(first.toLowerCase())) {
    return true;
  }

  for (const segment of segments) {
    if (segment === "." || segment === ".." || segment.startsWith(".")) {
      return true;
    }
  }

  return false;
}

function isInsideRoot(rootRealDir: string, candidateRealPath: string): boolean {
  const rootCmp = process.platform === "win32" ? rootRealDir.toLowerCase() : rootRealDir;
  const candCmp =
    process.platform === "win32" ? candidateRealPath.toLowerCase() : candidateRealPath;
  const rel = path.relative(rootCmp, candCmp);
  if (rel === "") {
    return true;
  }
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Resolves and validates that `targetPath` (relative to `libraryRealDir` or absolute)
 * stays strictly within `libraryRealDir` after symlink resolution (`realpathSync`).
 * Works both for existing files/symlinks and not-yet-created files by resolving
 * the nearest existing ancestor directory.
 *
 * Throws HTTP 403 (`PATH_FORBIDDEN`) if the path escapes the vault root.
 */
export function assertPathInSandbox(libraryRealDir: string, targetPath: string): string {
  if (!targetPath || targetPath.includes("\0")) {
    throw new CheesesError(403, "PATH_FORBIDDEN", "目标路径非法。", {
      remediation: "请确保目标路径位于本地知识库根目录之内。",
    });
  }

  // Reject Windows drive-relative paths (e.g. `D:foo.md`) and UNC/device paths
  if (!path.isAbsolute(targetPath) && /^[A-Za-z]:/.test(targetPath.trim())) {
    throw new CheesesError(403, "PATH_FORBIDDEN", "禁止使用盘符相对路径。", {
      remediation: "请提供合法的知识库内相对路径或完整绝对路径。",
    });
  }
  if (targetPath.trim().startsWith("\\\\") || targetPath.trim().startsWith("//")) {
    throw new CheesesError(403, "PATH_FORBIDDEN", "禁止访问 UNC 网络共享或设备路径。", {
      remediation: "仅支持本机原生盘符目录内的知识库文件。",
    });
  }

  const normalizedRoot = fs.realpathSync(libraryRealDir);
  const candidateAbs = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(normalizedRoot, targetPath);

  // If the target itself exists, resolve symlinks directly on it.
  if (fs.existsSync(candidateAbs)) {
    const resolvedReal = fs.realpathSync(candidateAbs);
    if (!isInsideRoot(normalizedRoot, resolvedReal)) {
      throw new CheesesError(403, "PATH_FORBIDDEN", "目标路径越出知识库根目录沙箱，已拦截访问。", {
        remediation: "仅允许访问 CHEESES_LIBRARY_DIR 根目录内的文件。",
      });
    }
    return resolvedReal;
  }

  // Otherwise walk upward to the nearest existing ancestor and realpath it.
  const trailingSegments: string[] = [];
  let cursor = candidateAbs;
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      throw new CheesesError(403, "PATH_FORBIDDEN", "目标路径无法解析到有效目录。", {
        remediation: "请确保目标路径位于知识库根目录内。",
      });
    }
    trailingSegments.unshift(path.basename(cursor));
    cursor = parent;
  }

  const ancestorReal = fs.realpathSync(cursor);
  const finalResolved = path.resolve(ancestorReal, ...trailingSegments);
  if (!isInsideRoot(normalizedRoot, finalResolved)) {
    throw new CheesesError(403, "PATH_FORBIDDEN", "目标路径越出知识库根目录沙箱，已拦截访问。", {
      remediation: "仅允许访问 CHEESES_LIBRARY_DIR 根目录内的文件。",
    });
  }
  return finalResolved;
}

/**
 * Converts an absolute path inside the vault into a safe POSIX relative path,
 * ensuring local absolute paths are never leaked in API responses or errors.
 */
export function toSafeRelativePath(libraryRealDir: string, absPath: string): string {
  const rel = path.relative(libraryRealDir, absPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new CheesesError(403, "PATH_FORBIDDEN", "路径不在知识库根目录范围内。");
  }
  return toPosixPath(rel.split(path.sep).join("/"));
}

/**
 * Validates that a candidate SourceDocument relative path:
 * 1) Is not in excluded product/hidden directories (`concepts/`, `ontology/`, `.*`)
 * 2) Rejects Windows adversarial paths (drive-relative, UNC, ADS `:`, reserved names)
 * 3) Stays strictly inside `libraryRealDir` after `realpath` resolution
 * 4) Optionally enforces `.md` extension
 */
export function assertSourceFilePath(
  libraryRealDir: string,
  rawRelPath: string,
  options?: { requireMarkdown?: boolean },
): { absPath: string; relPath: string } {
  const unsafeReason = detectUnsafeRelPathReason(rawRelPath);
  if (unsafeReason !== null) {
    throw new CheesesError(403, "PATH_FORBIDDEN", `原始文档路径非法（${unsafeReason}），已拦截。`, {
      details: [{ field: "relative_path", message: unsafeReason }],
      remediation:
        "请传入相对于 CHEESES_LIBRARY_DIR 的合法 Markdown 文件路径（如 notes/kafka.md）。",
    });
  }

  const normalizedInput = normalizeRelPath(rawRelPath);
  if (!normalizedInput || path.isAbsolute(rawRelPath)) {
    throw new CheesesError(
      403,
      "PATH_FORBIDDEN",
      "原始文档必须使用知识库内的相对路径，禁止使用绝对路径或空路径。",
      {
        details: [{ field: "relative_path", message: "仅接受库内相对路径" }],
        remediation: "请传入相对于 CHEESES_LIBRARY_DIR 的 Markdown 文件路径（如 notes/kafka.md）。",
      },
    );
  }

  if (isExcludedSourceRelPath(normalizedInput)) {
    throw new CheesesError(
      403,
      "PATH_FORBIDDEN",
      "禁止将产物目录（concepts/、ontology/）或隐藏目录文件作为原始文档登记或扫描。",
      {
        details: [{ file: normalizedInput, field: "relative_path" }],
        remediation: "请选择知识库内普通原始笔记目录中的 .md 文件。",
      },
    );
  }

  const absPath = assertPathInSandbox(libraryRealDir, normalizedInput);
  const safeRelPath = toSafeRelativePath(libraryRealDir, absPath);

  // Re-check after symlink resolution (e.g., symlink pointing into concepts/ or ontology/)
  if (isExcludedSourceRelPath(safeRelPath)) {
    throw new CheesesError(
      403,
      "PATH_FORBIDDEN",
      "目标路径解析后指向产物目录或隐藏目录，已拦截访问。",
      {
        details: [{ file: safeRelPath, field: "relative_path" }],
        remediation: "请选择知识库内非产物目录的普通 .md 文件。",
      },
    );
  }

  const requireMarkdown = options?.requireMarkdown ?? true;
  if (requireMarkdown && !safeRelPath.toLowerCase().endsWith(".md")) {
    throw new CheesesError(422, "VALIDATION_ERROR", "原始文档仅支持 Markdown（.md）文件。", {
      details: [{ file: safeRelPath, field: "relative_path", message: "文件扩展名必须为 .md" }],
    });
  }

  return { absPath, relPath: safeRelPath };
}

export interface VaultRuntimePaths {
  readonly cheesesDir: string;
  readonly indexSqlitePath: string;
  readonly collabSqlitePath: string;
  readonly vectorsSqlitePath: string;
  readonly localSecurityPath: string;
  readonly writeIntentPath: string;
  readonly auditChainHeadPath: string;
}

/**
 * Resolves `.cheeses/` runtime file paths inside `libraryRealDir` (v2.0 dual SQLite layout).
 */
export function getVaultRuntimePaths(libraryRealDir: string): VaultRuntimePaths {
  const cheesesDir = path.join(libraryRealDir, ".cheeses");
  return {
    cheesesDir,
    indexSqlitePath: path.join(cheesesDir, "index.sqlite"),
    collabSqlitePath: path.join(cheesesDir, "collab.sqlite"),
    vectorsSqlitePath: path.join(cheesesDir, "vectors.sqlite"),
    localSecurityPath: path.join(cheesesDir, "local-security.json"),
    writeIntentPath: path.join(cheesesDir, "write-intent.json"),
    auditChainHeadPath: path.join(cheesesDir, "audit-chain-head.json"),
  };
}
