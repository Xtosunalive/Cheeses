import path from "node:path";
import { type IgnorePathEntry, type PendingConcept, normalizeTerm } from "@cheeses/shared";
import { isDocumentVisibleToActor } from "./document-visibility.js";
import type { ActorFilter } from "./member-source-dirs.js";
import type { RuntimeDocument } from "./read-model.js";

/**
 * 构造按读者可见性动态判定「裸短名是否为唯一可见活跃 `.md`」的谓词：
 * - 仅遍历当前读者可见的活跃文档，对不可见/他人私有/黑名单/`ignore_paths` 零依赖；
 * - 唯一可见（计数 === 1）返回 `true`，0 篇或重名歧义（≥ 2 篇）返回 `false`。
 */
export function createVisibleDocShortNamePredicate(
  documentsById: ReadonlyMap<string, RuntimeDocument>,
  ignorePaths: readonly IgnorePathEntry[],
  actor?: ActorFilter,
): (rawTarget: string) => boolean {
  const visibleShortNameCounts = new Map<string, number>();

  for (const runtimeDoc of documentsById.values()) {
    if (!isDocumentVisibleToActor(runtimeDoc, actor, ignorePaths)) {
      continue;
    }
    const base = path.posix.basename(runtimeDoc.document.relative_path.replace(/\\/g, "/"));
    const stem = normalizeTerm(base.toLowerCase().endsWith(".md") ? base.slice(0, -3) : base);
    if (!stem) continue;
    visibleShortNameCounts.set(stem, (visibleShortNameCounts.get(stem) ?? 0) + 1);
  }

  return (rawTarget: string): boolean => {
    const normalized = normalizeTerm(rawTarget.trim());
    return normalized.length > 0 && visibleShortNameCounts.get(normalized) === 1;
  };
}

/** 仅对 AST 双链产生的待确认候选（`origin === "wikilink"` 或缺省）应用可见文档短名去噪。 */
export function isHiddenWikilinkPending(
  pending: Pick<PendingConcept, "name" | "origin">,
  isVisibleDocShortName: (rawTarget: string) => boolean,
): boolean {
  return (pending.origin ?? "wikilink") === "wikilink" && isVisibleDocShortName(pending.name);
}
