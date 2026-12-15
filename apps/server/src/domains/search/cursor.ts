import { createHash } from "node:crypto";
import { PassageCursorPayloadSchema } from "@cheeses/shared";
import type { ActorFilter } from "../../core/member-source-dirs.js";

/**
 * 搜索分页游标编解码与范围指纹（M35）：
 * - 仅写入注册表 `library_id`、索引范围哈希与数字偏移，不含本机路径、读者或查询明文；
 * - 切库、换读者、改查询、改类别或索引更新后游标自动失效，要求前端重查。
 */
export function buildSearchIndexEpoch(input: {
  readonly ontologyVersion: number;
  readonly lastSyncedAt: string | null;
  readonly actor?: ActorFilter;
  readonly query: string;
  readonly scope: "documents" | "concepts";
}): string {
  const reader =
    input.actor && "user_id" in input.actor
      ? [input.actor.user_id, input.actor.system_role]
      : (input.actor?.kind ?? null);
  const scopeHash = createHash("sha256")
    .update(JSON.stringify([reader, input.query, input.scope]))
    .digest("base64url");
  return `${input.ontologyVersion}:${input.lastSyncedAt ?? ""}:${scopeHash}`;
}

export function encodeSearchCursor(payload: {
  readonly library_id: string;
  readonly index_epoch: string;
  readonly offset: number;
}): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function resolveSearchCursorOffset(
  cursor: string | undefined,
  libraryId: string,
  indexEpoch: string,
): { readonly ok: true; readonly offset: number } | { readonly ok: false } {
  if (!cursor) return { ok: true, offset: 0 };
  try {
    const parsed = PassageCursorPayloadSchema.safeParse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
    );
    if (!parsed.success) return { ok: false };
    if (parsed.data.library_id !== libraryId || parsed.data.index_epoch !== indexEpoch) {
      return { ok: false };
    }
    return { ok: true, offset: parsed.data.offset };
  } catch {
    return { ok: false };
  }
}
