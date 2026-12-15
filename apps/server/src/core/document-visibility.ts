import type { IgnorePathEntry } from "@cheeses/shared";
import { isBlacklistedRelPath } from "./ignore-paths.js";
import { type ActorFilter, canActorSeeAuthor } from "./member-source-dirs.js";
import type { RuntimeDocument } from "./read-model.js";

/**
 * 统一文档读可见性判定（M36 / VAL-20）：
 * - 须已挂载、未被系统黑名单或当前 `ignore_paths` 排除、且满足作者隔离规则；
 * - 供文档引用、反向查询、相关记录与搜索统一复用。
 */
export function isDocumentVisibleToActor(
  runtimeDoc: RuntimeDocument | undefined,
  actor?: ActorFilter,
  ignorePaths?: readonly IgnorePathEntry[],
): runtimeDoc is RuntimeDocument {
  if (!runtimeDoc) return false;
  if (runtimeDoc.document.mount_status !== "mounted") return false;
  if (runtimeDoc.document.excluded_by_blacklist) return false;
  if (ignorePaths && ignorePaths.length > 0) {
    if (isBlacklistedRelPath(runtimeDoc.document.relative_path, ignorePaths)) {
      return false;
    }
  }
  return canActorSeeAuthor(actor, runtimeDoc.document.author_user_id);
}
