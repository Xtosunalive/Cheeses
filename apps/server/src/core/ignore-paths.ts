import {
  CheesesError,
  type IgnorePathEntry,
  detectUnsafeRelPathReason,
  normalizePosixRelPath,
} from "@cheeses/shared";

/**
 * VAL-06 目录黑名单纯函数（契约 06 §三 / §一 EC-05，零 I/O）：
 * - 系统硬排除（concepts/、ontology/、.git/、.obsidian/、.cheeses/ 及任意 `.` 开头段）
 *   与用户配置 `ontology.yaml#ignore_paths` 叠加生效；
 * - 用户配置严禁 `..` 穿越、空段、覆盖系统硬排除目录；
 * - 同 (source_root, path_prefix) 重复由调用方（domains）查重，此处只做单条校验。
 */

/** System hard-excluded top-level directories (contract 06 §一, shared with boot/sandbox EC-05). */
const SYSTEM_HARD_EXCLUDED_TOP_DIRS: ReadonlySet<string> = new Set([
  "concepts",
  "ontology",
  ".git",
  ".obsidian",
  ".cheeses",
]);

/**
 * Normalizes a raw ignore-path prefix into clean POSIX form:
 * backslashes unified, leading `./` and leading/trailing slashes stripped.
 * Any `..` segment is rejected fail-closed (VAL-06 穿越禁令) with a 422 CheesesError.
 */
export function normalizeIgnorePathPrefix(raw: string): string {
  const nfc = raw.normalize("NFC").trim();
  if (nfc.startsWith("\\\\") || nfc.startsWith("//")) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "排除目录路径禁止使用 UNC 或设备路径，已拦截。",
      {
        details: [{ rule: "VAL-06", field: "path_prefix", message: `"${raw}" 非法` }],
        remediation: "请填写知识库内的正常相对目录（如 archive 或 notes/tmp）。",
      },
    );
  }
  // VAL-06 兼容单个前导 `/`（如 `/lead/` -> `lead`），同时保留对盘符/ADS/保留设备名/`..` 的拦截
  const candidate = nfc.startsWith("/") ? nfc.slice(1) : nfc;
  const unsafeReason = detectUnsafeRelPathReason(candidate);
  if (unsafeReason !== null) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `排除目录路径非法（${unsafeReason}），已拦截。`,
      {
        details: [
          {
            rule: "VAL-06",
            field: "path_prefix",
            message: `"${raw}" 非法：${unsafeReason}`,
          },
        ],
        remediation: "请填写知识库内的正常相对目录（如 archive 或 notes/tmp）。",
      },
    );
  }
  return normalizePosixRelPath(candidate);
}

/**
 * Non-throwing prefix canonicalizer for matching/deduping persisted YAML entries
 * (contract 06 §2.1 允许手写尾斜杠如 `archive/`).
 */
export function stripIgnorePathSlashes(raw: string): string {
  return raw
    .normalize("NFC")
    .replace(/\\/g, "/")
    .trim()
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
}

/**
 * Exact-boundary prefix match: `relPath === prefix` or `relPath` strictly under `prefix/`.
 * `notes/a.md` is NOT matched by prefix `notes/a` (边界不吞同级兄弟路径).
 * Tolerates trailing/leading slashes in `prefix` (e.g. `archive/` hand-written in YAML).
 */
export function matchesIgnorePath(relPath: string, prefix: string): boolean {
  const cleanRel = stripIgnorePathSlashes(relPath);
  const cleanPrefix = stripIgnorePathSlashes(prefix);
  if (cleanRel.length === 0 || cleanPrefix.length === 0) {
    return false;
  }
  return cleanRel === cleanPrefix || cleanRel.startsWith(`${cleanPrefix}/`);
}

/**
 * Returns the canonicalized rule prefix that matches `relPath`, or `null` when not blacklisted.
 * `0.2` 所有原始文档均位于 default 主库根（外部只读源挂载归 1.1+）。
 */
export function findMatchingIgnorePathPrefix(
  relPath: string,
  ignorePaths: readonly { source_root?: string; path_prefix: string }[],
): string | null {
  for (const entry of ignorePaths) {
    if ((entry.source_root ?? "default") !== "default") {
      continue;
    }
    if (matchesIgnorePath(relPath, entry.path_prefix)) {
      return stripIgnorePathSlashes(entry.path_prefix);
    }
  }
  return null;
}

/**
 * Whether a document relative path hits the configured blacklist.
 */
export function isBlacklistedRelPath(
  relPath: string,
  ignorePaths: readonly { source_root?: string; path_prefix: string }[],
): boolean {
  return findMatchingIgnorePathPrefix(relPath, ignorePaths) !== null;
}

/**
 * 待确认候选隔离谓词（ADR-071 ②，契约 06 §5.1 口径补充）：证据任一条命中
 * `ontology.yaml#ignore_paths` 即整条隔离——已排除目录对 AI 不可见，其未确认候选
 * （双链即时行与 LLM 存量行统一承载）不进任何默认待确认投影与计数；取消排除即
 * 随下一次投影恢复（零删除、可逆，不吞用户已产生的提案数据）。
 */
export function isPendingEvidenceQuarantined(
  evidence: readonly { relative_path: string; document_id?: string }[],
  ignorePaths: readonly { source_root?: string; path_prefix: string }[],
  resolveDocument?: (
    documentId: string,
  ) => { readonly relative_path: string; readonly excluded_by_blacklist?: boolean } | undefined,
): boolean {
  return evidence.some((ev) => {
    if (isBlacklistedRelPath(ev.relative_path, ignorePaths)) return true;
    if (!resolveDocument || !ev.document_id) return false;
    const liveDoc = resolveDocument(ev.document_id);
    return Boolean(
      liveDoc &&
        (liveDoc.excluded_by_blacklist || isBlacklistedRelPath(liveDoc.relative_path, ignorePaths)),
    );
  });
}

/**
 * VAL-06 single-entry validation for an `ontology.yaml#ignore_paths` candidate
 * (`{ source_root, path_prefix }`). Pure check — no disk I/O, no dedup (caller dedups).
 * - `..` traversal -> 422
 * - empty / blank normalized prefix -> 422
 * - covering system hard-excluded dirs (concepts/ontology/.git/.obsidian/.cheeses)
 *   or ANY dot-prefixed segment -> 422
 * - unknown source_root (when `sourceRoots` provided, non-default alias) -> 422
 */
export function validateIgnorePathEntry(
  entry: { source_root?: string; path_prefix: string },
  sourceRoots?: readonly { id: string }[],
): void {
  const sourceRoot = entry.source_root ?? "default";
  const normalized = normalizeIgnorePathPrefix(entry.path_prefix);

  if (normalized.length === 0) {
    throw new CheesesError(422, "VALIDATION_ERROR", "排除目录路径前缀不能为空。", {
      details: [
        {
          rule: "VAL-06",
          field: "path_prefix",
          message: "path_prefix 规范化后为空",
        },
      ],
      remediation: "请填写知识库内的正常相对目录（如 archive）。",
    });
  }

  const segments = normalized.split("/");
  for (const segment of segments) {
    if (segment.length === 0) {
      throw new CheesesError(422, "VALIDATION_ERROR", "排除目录路径包含空段，已拦截。", {
        details: [
          {
            rule: "VAL-06",
            field: "path_prefix",
            message: `"${entry.path_prefix}" 存在空段`,
          },
        ],
        remediation: "请填写连续的相对目录路径，不要夹带空段。",
      });
    }
    if (segment.startsWith(".")) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "排除目录严禁覆盖系统硬排除目录或隐藏目录（`.` 开头段），这些目录已被系统始终排除。",
        {
          details: [
            {
              rule: "VAL-06",
              field: "path_prefix",
              message: `"${normalized}" 命中隐藏/系统段 "${segment}"`,
            },
          ],
          remediation: "隐藏目录与系统目录本就不会纳入管护，无需重复排除。",
        },
      );
    }
  }

  const first = segments[0]!;
  if (SYSTEM_HARD_EXCLUDED_TOP_DIRS.has(first.toLowerCase())) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `排除目录严禁覆盖系统硬排除目录 "${first}/"，该目录已被系统始终排除。`,
      {
        details: [
          {
            rule: "VAL-06",
            field: "path_prefix",
            message: `"${normalized}" 首段命中系统硬排除目录`,
          },
        ],
        remediation: "concepts/、ontology/ 等系统目录本就不在管护范围，无需重复排除。",
      },
    );
  }

  if (
    sourceRoots &&
    sourceRoot !== "default" &&
    !sourceRoots.some((root) => root.id === sourceRoot)
  ) {
    throw new CheesesError(422, "VALIDATION_ERROR", `排除目录引用了未知文档源 "${sourceRoot}"。`, {
      details: [
        {
          rule: "VAL-06",
          field: "source_root",
          message: `"${sourceRoot}" 不在已定义的文档源中`,
        },
      ],
      remediation: "请先定义该文档源，或使用默认主库。",
    });
  }
}
