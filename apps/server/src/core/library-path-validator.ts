import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CheesesError } from "@cheeses/shared";

function normalizeForComparison(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isSubPath(parentPath: string, childPath: string): boolean {
  const rel = path.relative(parentPath, childPath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** 跨平台判定两个规范化路径是否完全重合或存在父子嵌套重叠（win32 大小写不敏感）。 */
export function isSameOrNestedPath(pathA: string, pathB: string): boolean {
  const normA = normalizeForComparison(pathA);
  const normB = normalizeForComparison(pathB);
  return normA === normB || isSubPath(normA, normB) || isSubPath(normB, normA);
}

export function isSameCanonicalPath(pathA: string, pathB: string): boolean {
  return normalizeForComparison(pathA) === normalizeForComparison(pathB);
}

function getErrnoCode(err: unknown): string | undefined {
  return err && typeof err === "object" && "code" in err
    ? String((err as { code?: unknown }).code)
    : undefined;
}

function expandLeadingHome(trimmed: string): string {
  if (trimmed === "~") {
    return os.homedir();
  }
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

/**
 * 校验并规范化知识库目录路径：
 * 1. 先拦截空字节与 `..` 遍历段（403 PATH_FORBIDDEN）；
 * 2. 展开前导 `~` 为当前用户主目录；
 * 3. 核验目录存在且可读可写（不存在/非目录 -> 422 VALIDATION_ERROR；无权限 -> 403 PATH_FORBIDDEN）；
 * 4. `fs.realpathSync` 消解符号链接为唯一物理路径。
 */
export function validateLibraryDirectory(rawPath: string): string {
  if (rawPath.includes("\0")) {
    throw new CheesesError(403, "PATH_FORBIDDEN", "知识库路径不合法，已被安全拦截。");
  }
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) {
    throw new CheesesError(422, "VALIDATION_ERROR", "知识库目录路径不能为空。");
  }
  if (trimmed.split(/[/\\]+/).includes("..")) {
    throw new CheesesError(403, "PATH_FORBIDDEN", "知识库路径不合法，已被安全拦截。");
  }
  const expanded = expandLeadingHome(trimmed);
  if (expanded.split(/[/\\]+/).includes("..")) {
    throw new CheesesError(403, "PATH_FORBIDDEN", "知识库路径不合法，已被安全拦截。");
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(expanded);
  } catch (err) {
    const code = getErrnoCode(err);
    if (code === "EACCES" || code === "EPERM") {
      throw new CheesesError(403, "PATH_FORBIDDEN", "目标目录无访问权限，无法挂载知识库。", {
        cause: err,
      });
    }
    throw new CheesesError(422, "VALIDATION_ERROR", "目标目录不存在或不是有效目录。", {
      cause: err,
    });
  }

  if (!stat.isDirectory()) {
    throw new CheesesError(422, "VALIDATION_ERROR", "目标目录不存在或不是有效目录。");
  }

  try {
    fs.accessSync(expanded, fs.constants.R_OK | fs.constants.W_OK);
  } catch (err) {
    const code = getErrnoCode(err);
    if (code === "EACCES" || code === "EPERM") {
      throw new CheesesError(403, "PATH_FORBIDDEN", "目标目录无读写权限，无法挂载知识库。", {
        cause: err,
      });
    }
    throw new CheesesError(422, "VALIDATION_ERROR", "目标目录不存在或不是有效目录。", {
      cause: err,
    });
  }

  try {
    return fs.realpathSync(expanded);
  } catch (err) {
    const code = getErrnoCode(err);
    if (code === "EACCES" || code === "EPERM") {
      throw new CheesesError(403, "PATH_FORBIDDEN", "目标目录无访问权限，无法挂载知识库。", {
        cause: err,
      });
    }
    throw new CheesesError(422, "VALIDATION_ERROR", "目标目录不存在或不是有效目录。", {
      cause: err,
    });
  }
}
