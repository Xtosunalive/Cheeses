import {
  type AccessPolicy,
  CheesesError,
  DEFAULT_PASSAGE_EXPOSURE_POLICY,
  EXCLUDED_SOURCE_TOP_DIRS,
  type IgnorePathEntry,
  type PassageExposurePolicy,
  detectUnsafeRelPathReason,
  toPosixPath,
} from "@cheeses/shared";
import { isBlacklistedRelPath } from "./ignore-paths.js";

/**
 * v3.8 W4：原段直达 MCP 暴露策略纯函数（零 I/O，Fail-Closed）。
 * 统一规范化与校验 `access_policy.passage_exposure.allowed_dir_prefixes`（VAL-21），
 * 并提供路径暴露判定与文档授权谓词供 `core/policy`、`domains/ontology` 与 `domains/mcp` 复用。
 */

const EXCLUDED_TOP_DIR_SET: ReadonlySet<string> = new Set(
  EXCLUDED_SOURCE_TOP_DIRS.map((dir) => dir.toLowerCase()),
);

export interface McpPassageDocLike {
  readonly relative_path: string;
  readonly mount_status: string;
  readonly excluded_by_blacklist: boolean;
  readonly author_user_id?: string | null;
  readonly author_locked?: boolean;
}

function stripRelativeSlashes(raw: string): string {
  return toPosixPath(raw.normalize("NFC"))
    .trim()
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
}

function detectHiddenOrSystemExcludedReason(normalizedPath: string): string | null {
  if (!normalizedPath) return "目录前缀不能为空";
  const segments = normalizedPath.split("/");
  const first = segments[0];
  if (!first) return "目录前缀不能为空";
  if (EXCLUDED_TOP_DIR_SET.has(first.toLowerCase())) {
    return `禁止指向系统硬排除目录 "${first}/"`;
  }
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") return `包含非法路径段 "${seg}"`;
    if (seg.startsWith(".")) return `禁止指向隐藏目录段 "${seg}"`;
  }
  return null;
}

function throwVal21Error(rawItem: string, reason: string): never {
  throw new CheesesError(
    422,
    "VALIDATION_ERROR",
    `MCP 原段暴露目录前缀「${rawItem}」非法（${reason}），已拦截。`,
    {
      details: [
        {
          rule: "VAL-21",
          field: "passage_exposure.allowed_dir_prefixes",
          message: `非法前缀 "${rawItem}"：${reason}`,
        },
      ],
      remediation:
        "请填写知识库内的普通相对目录（如 notes 或 面试），禁止绝对路径、穿越段或系统/隐藏目录。",
    },
  );
}

export function resolvePassageExposurePolicy(
  accessPolicy: AccessPolicy | undefined,
): PassageExposurePolicy {
  return accessPolicy?.passage_exposure ?? DEFAULT_PASSAGE_EXPOSURE_POLICY;
}

export function normalizePassageExposurePrefixes(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  const normalizedList: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || item.includes("\0") || item.trim().length === 0) {
      throwVal21Error(String(item ?? ""), "目录前缀不能为空或包含空字节");
    }
    const trimmed = item.normalize("NFC").trim();
    if (trimmed.startsWith("/") || trimmed.startsWith("\\") || /^[A-Za-z]:/.test(trimmed)) {
      throwVal21Error(item, "禁止使用绝对路径、UNC 路径或盘符路径");
    }
    const unsafeReason = detectUnsafeRelPathReason(item);
    if (unsafeReason !== null) throwVal21Error(item, unsafeReason);

    const normalized = stripRelativeSlashes(item);
    if (normalized.length === 0) throwVal21Error(item, "目录前缀规范化后不能为空");
    const excludedReason = detectHiddenOrSystemExcludedReason(normalized);
    if (excludedReason !== null) throwVal21Error(item, excludedReason);

    if (!seen.has(normalized)) {
      seen.add(normalized);
      normalizedList.push(normalized);
    }
  }
  return normalizedList;
}

export function isPathExposedToMcpPassages(
  relativePath: string,
  policy: PassageExposurePolicy | undefined,
  ignorePaths: readonly IgnorePathEntry[],
): boolean {
  if (!policy?.enabled || policy.allowed_dir_prefixes.length === 0) return false;
  if (!relativePath || detectUnsafeRelPathReason(relativePath) !== null) return false;
  if (isBlacklistedRelPath(relativePath, ignorePaths)) return false;

  const normPath = stripRelativeSlashes(relativePath);
  if (!normPath || detectHiddenOrSystemExcludedReason(normPath) !== null) return false;

  for (const rawPrefix of policy.allowed_dir_prefixes) {
    if (!rawPrefix || detectUnsafeRelPathReason(rawPrefix) !== null) continue;
    const normPrefix = stripRelativeSlashes(rawPrefix);
    if (!normPrefix || detectHiddenOrSystemExcludedReason(normPrefix) !== null) continue;
    if (normPath === normPrefix || normPath.startsWith(`${normPrefix}/`)) return true;
  }
  return false;
}

export function isPassageDocAuthorizedForMcp(
  doc: McpPassageDocLike | undefined,
  accessPolicy: AccessPolicy | undefined,
  ignorePaths: readonly IgnorePathEntry[],
  primaryOwnerUserId?: string | null,
): boolean {
  if (!doc || doc.mount_status !== "mounted" || doc.excluded_by_blacklist) return false;
  if (doc.author_user_id) {
    if (doc.author_locked === true) return false;
    if (!primaryOwnerUserId || doc.author_user_id !== primaryOwnerUserId) return false;
  }
  return isPathExposedToMcpPassages(
    doc.relative_path,
    resolvePassageExposurePolicy(accessPolicy),
    ignorePaths,
  );
}
