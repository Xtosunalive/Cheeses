import path from "node:path";
import { type IgnorePathEntry, type PendingConcept, normalizeTerm } from "@cheeses/shared";
import { parseDocument } from "yaml";
import { splitMarkdownFrontmatter } from "./block-patcher.js";
import { isDocumentVisibleToActor } from "./document-visibility.js";
import type { ActorFilter } from "./member-source-dirs.js";
import type { RuntimeDocument } from "./read-model.js";

const titleAliases = new WeakMap<RuntimeDocument, string | null>();

export function extractFrontmatterTitleAlias(markdown: string): string | null {
  const { frontmatterRaw } = splitMarkdownFrontmatter(markdown);
  if (!frontmatterRaw) return null;
  try {
    const parsed = parseDocument(frontmatterRaw, { uniqueKeys: true });
    if (parsed.errors.length > 0) return null;
    const value = parsed.get("title");
    return typeof value === "string" ? value.trim() || null : null;
  } catch {
    return null;
  }
}

export function getRuntimeTitleAlias(runtimeDoc: RuntimeDocument): string | null {
  const cached = titleAliases.get(runtimeDoc);
  if (cached !== undefined) return cached;
  const alias = extractFrontmatterTitleAlias(runtimeDoc.content_markdown ?? "");
  titleAliases.set(runtimeDoc, alias);
  return alias;
}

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
    const names = new Set([
      stem,
      normalizeTerm(runtimeDoc.document.title),
      normalizeTerm(getRuntimeTitleAlias(runtimeDoc) ?? ""),
    ]);
    for (const name of names) {
      if (name) visibleShortNameCounts.set(name, (visibleShortNameCounts.get(name) ?? 0) + 1);
    }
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
