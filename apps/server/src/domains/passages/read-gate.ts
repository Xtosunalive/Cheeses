import { type PassageSearchQuery, normalizeTerm } from "@cheeses/shared";
import { type ActorFilter, canActorSeeAuthor } from "../../core/member-source-dirs.js";
import type { RuntimeDocument } from "../../core/read-model.js";
import type { PassageIndexRow } from "../../core/sqlite-passage-ops.js";

/**
 * 原段取材可读性门禁与结构化筛选谓词。
 */
export function isDocReadable(
  doc: RuntimeDocument | undefined,
  actor?: ActorFilter,
): doc is RuntimeDocument {
  if (!doc) return false;
  if (doc.document.mount_status !== "mounted" || doc.document.excluded_by_blacklist) {
    return false;
  }
  return canActorSeeAuthor(actor, doc.document.author_user_id);
}

export function matchesPassageFilters(
  row: PassageIndexRow,
  doc: RuntimeDocument,
  query: Pick<PassageSearchQuery, "project_scope" | "dir_prefix" | "passage_kind">,
): boolean {
  if (query.project_scope && row.anchors.project_scope !== normalizeTerm(query.project_scope)) {
    return false;
  }
  if (query.dir_prefix && !doc.document.relative_path.startsWith(query.dir_prefix)) {
    return false;
  }
  if (query.passage_kind && row.passage_kind !== query.passage_kind) {
    return false;
  }
  return true;
}
