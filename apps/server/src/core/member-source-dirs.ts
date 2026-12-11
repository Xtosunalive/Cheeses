import {
  type AuthContext,
  CheesesError,
  type MemberSourceDir,
  detectUnsafeRelPathReason,
  toPosixPath,
} from "@cheeses/shared";

const SYSTEM_HARD_EXCLUDED_TOP_DIRS: ReadonlySet<string> = new Set([
  "concepts",
  "ontology",
  ".git",
  ".obsidian",
  ".cheeses",
]);

export type ActorFilter =
  | Pick<Extract<AuthContext, { kind: "user" }>, "user_id" | "system_role">
  | AuthContext;

export function canActorSeeAuthor(
  actor: ActorFilter | undefined,
  authorUserId: string | null | undefined,
): boolean {
  if (!actor) {
    return true;
  }
  if ("kind" in actor) {
    if (actor.kind !== "user") {
      return false;
    }
    if (actor.system_role === "owner") {
      return true;
    }
    return typeof authorUserId === "string" && authorUserId === actor.user_id;
  }
  if (actor.system_role === "owner") {
    return true;
  }
  return typeof authorUserId === "string" && authorUserId === actor.user_id;
}

/**
 * 规范化 `ontology.yaml#member_source_dirs[].path_prefix`（ADR-094）：
 * - 统一正斜杠、剥离前导 `./`、确保以 `/` 结尾；
 * - 拒绝绝对路径、`..` 穿越、空段、`.` 开头隐藏目录及系统硬排除目录。
 */
export function normalizeMemberSourceDirPrefix(raw: string): string {
  const unified = toPosixPath(raw.normalize("NFC")).trim();
  if (unified.length === 0) {
    throw new CheesesError(422, "VALIDATION_ERROR", "成员私有目录路径前缀不能为空。", {
      details: [{ field: "path_prefix", message: "path_prefix 不能为空" }],
    });
  }
  if (unified.startsWith("/") || raw.trim().startsWith("\\\\") || /^[a-zA-Z]:/.test(unified)) {
    throw new CheesesError(422, "VALIDATION_ERROR", "成员私有目录严禁使用绝对路径。", {
      details: [{ field: "path_prefix", message: `"${raw}" 为绝对路径` }],
    });
  }
  const unsafeReason = detectUnsafeRelPathReason(raw);
  if (unsafeReason !== null) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `成员私有目录路径非法（${unsafeReason}），已拦截。`,
      {
        details: [{ field: "path_prefix", message: unsafeReason }],
      },
    );
  }

  const stripped = unified.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  if (stripped.length === 0) {
    throw new CheesesError(422, "VALIDATION_ERROR", "成员私有目录路径前缀不能为空。", {
      details: [{ field: "path_prefix", message: "path_prefix 规范化后为空" }],
    });
  }

  const segments = stripped.split("/");
  for (const segment of segments) {
    if (segment === "..") {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "成员私有目录路径严禁包含 .. 穿越段，已拦截。",
        {
          details: [{ field: "path_prefix", message: `"${raw}" 含 ".." 穿越段` }],
        },
      );
    }
    if (segment.length === 0 || segment === ".") {
      throw new CheesesError(422, "VALIDATION_ERROR", "成员私有目录路径包含空段或无效段。", {
        details: [{ field: "path_prefix", message: `"${raw}" 存在空段或 "."` }],
      });
    }
    if (segment.startsWith(".")) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "成员私有目录严禁指向隐藏目录（`.` 开头段）。",
        {
          details: [{ field: "path_prefix", message: `"${stripped}" 命中隐藏目录 "${segment}"` }],
        },
      );
    }
  }

  const first = segments[0]!;
  if (SYSTEM_HARD_EXCLUDED_TOP_DIRS.has(first.toLowerCase())) {
    throw new CheesesError(422, "VALIDATION_ERROR", `成员私有目录严禁覆盖系统目录 "${first}/"。`, {
      details: [{ field: "path_prefix", message: `"${stripped}" 命中系统目录 "${first}"` }],
    });
  }

  return `${stripped}/`;
}

/**
 * 校验并规范化 `ontology.yaml#member_source_dirs[]`，拒绝重复前缀。
 */
export function validateMemberSourceDirs(
  entries: readonly MemberSourceDir[] | undefined,
): MemberSourceDir[] {
  if (!entries || entries.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const normalizedList: MemberSourceDir[] = [];
  for (const entry of entries) {
    const normalizedPrefix = normalizeMemberSourceDirPrefix(entry.path_prefix);
    if (seen.has(normalizedPrefix)) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        `成员私有目录前缀 "${normalizedPrefix}" 重复配置。`,
        {
          details: [{ field: "member_source_dirs", message: `重复前缀 ${normalizedPrefix}` }],
        },
      );
    }
    seen.add(normalizedPrefix);
    normalizedList.push({
      ...entry,
      path_prefix: normalizedPrefix,
    });
  }
  return normalizedList;
}

function canonicalizePrefixForMatch(raw: string): string {
  const clean = raw
    .normalize("NFC")
    .replace(/\\/g, "/")
    .trim()
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
  return clean.length > 0 ? `${clean}/` : "";
}

/**
 * 按最长目录前缀派生文档 `author_user_id`（ADR-094）：
 * - 命中 `member_source_dirs[]` 时返回 `{ author_user_id, author_locked: true }`；
 * - 未命中时回退至 `fallbackAuthorUserId ?? null` 且 `author_locked: false`。
 */
export function resolveDocumentAuthorFromDirs(
  relPath: string,
  memberSourceDirs: readonly MemberSourceDir[] | undefined,
  fallbackAuthorUserId?: string | null,
  defaultOwnerUserId?: string | null,
): { readonly author_user_id: string | null; readonly author_locked: boolean } {
  const cleanRel = relPath
    .normalize("NFC")
    .replace(/\\/g, "/")
    .trim()
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+/, "");

  let bestMatch: { userId: string; prefixLen: number } | null = null;
  for (const entry of memberSourceDirs ?? []) {
    const prefix = canonicalizePrefixForMatch(entry.path_prefix);
    if (!prefix) continue;
    if (cleanRel.startsWith(prefix)) {
      if (!bestMatch || prefix.length > bestMatch.prefixLen) {
        bestMatch = { userId: entry.user_id, prefixLen: prefix.length };
      }
    }
  }

  if (bestMatch) {
    return { author_user_id: bestMatch.userId, author_locked: true };
  }
  return {
    author_user_id:
      fallbackAuthorUserId === undefined ? (defaultOwnerUserId ?? null) : fallbackAuthorUserId,
    author_locked: false,
  };
}
