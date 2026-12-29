import path from "node:path";
import { type DocumentLinkResolutionStatus, normalizeTerm } from "@cheeses/shared";
import { parseDocument } from "yaml";
import { splitMarkdownFrontmatter } from "../../core/block-patcher.js";
import type { DocumentSubpathIndex, ExtractedDocumentLink } from "./document-link-extract.js";

/**
 * 文档链接目标消歧与章节/块定位纯逻辑（M36 / VAL-18 / VAL-19）：
 * - 明确路径（本地相对链接或含 `/` 双链）失效绝不退回短名；
 * - 短名双链须在「活跃文档 ∪ 已排除路径安全清单」内全局唯一才可绑定；
 *   排除目录仅用于否决误绑，绝不因可见范围变化改绑剩余同名文件；
 * - 目录清单不完整（`catalogComplete=false`）时不猜短名；
 * - 文件确定但章节/块失效时仅开文件并标 `target_subpath_missing=true`，不猜相似句。
 */

export interface LinkTargetCatalogEntry {
  readonly document_id: string;
  readonly relative_path: string;
  readonly title: string;
  readonly title_alias?: string | null;
  readonly subpaths: DocumentSubpathIndex;
}

export interface ExcludedLinkTargetIdentity {
  readonly relative_path: string;
  readonly title?: string;
  readonly title_alias?: string | null;
}

export interface LinkTargetCatalog {
  readonly byNormRelPath: ReadonlyMap<string, LinkTargetCatalogEntry>;
  readonly excludedNormRelPaths: ReadonlySet<string>;
  readonly activeShortNameIdentities: ReadonlyMap<
    string,
    ReadonlyMap<string, LinkTargetCatalogEntry>
  >;
  readonly excludedShortNameIds: ReadonlyMap<string, ReadonlySet<string>>;
  readonly catalogComplete: boolean;
}

export interface ResolvedLinkTarget {
  readonly status: DocumentLinkResolutionStatus;
  readonly target_document_id: string | null;
  readonly target_relative_path: string | null;
  readonly target_title: string | null;
  readonly target_line: number | null;
  readonly target_subpath_missing: boolean;
}

export function normalizeLinkRelPathKey(relPath: string): string {
  const posix = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  return normalizeTerm(posix);
}

function stemOfRelPath(relPath: string): string {
  const base = path.posix.basename(relPath.replace(/\\/g, "/"));
  const withoutExt = base.toLowerCase().endsWith(".md") ? base.slice(0, -3) : base;
  return normalizeTerm(withoutExt);
}

function addIdentityEntry(
  identities: Map<string, Map<string, LinkTargetCatalogEntry>>,
  key: string,
  entry: LinkTargetCatalogEntry,
): void {
  if (!key) return;
  const hits = identities.get(key) ?? new Map<string, LinkTargetCatalogEntry>();
  hits.set(entry.document_id, entry);
  identities.set(key, hits);
}

function addIdentityId(identities: Map<string, Set<string>>, key: string, id: string): void {
  if (!key) return;
  const hits = identities.get(key) ?? new Set<string>();
  hits.add(id);
  identities.set(key, hits);
}

export function extractFrontmatterTitleAlias(markdown: string): string | null {
  const { hasFrontmatter, frontmatterRaw } = splitMarkdownFrontmatter(markdown);
  if (!hasFrontmatter) return null;

  const parsed = parseDocument(frontmatterRaw, { uniqueKeys: true });
  if (parsed.errors.length > 0) return null;
  const value = parsed.get("title");
  if (typeof value !== "string") return null;
  const alias = value.trim();
  return alias || null;
}

export function buildLinkTargetCatalog(
  entries: readonly LinkTargetCatalogEntry[],
  excludedRelPaths: Iterable<string | ExcludedLinkTargetIdentity> = [],
  catalogComplete = true,
): LinkTargetCatalog {
  const byNormRelPath = new Map<string, LinkTargetCatalogEntry>();
  const activeShortNameIdentities = new Map<string, Map<string, LinkTargetCatalogEntry>>();

  for (const entry of entries) {
    const normPath = normalizeLinkRelPathKey(entry.relative_path);
    byNormRelPath.set(normPath, entry);
    const stem = stemOfRelPath(entry.relative_path);
    addIdentityEntry(activeShortNameIdentities, stem, entry);
    addIdentityEntry(activeShortNameIdentities, normalizeTerm(entry.title), entry);
    addIdentityEntry(activeShortNameIdentities, normalizeTerm(entry.title_alias ?? ""), entry);
  }

  const excludedNormRelPaths = new Set<string>();
  const excludedShortNameIds = new Map<string, Set<string>>();
  const excludedIdentities = new Map<
    string,
    { readonly relative_path: string; title?: string; title_alias?: string | null }
  >();
  for (const excluded of excludedRelPaths) {
    const relPath = typeof excluded === "string" ? excluded : excluded.relative_path;
    const title = typeof excluded === "string" ? undefined : excluded.title;
    const identityId = normalizeLinkRelPathKey(relPath);
    const normPath = identityId;
    const existing = excludedIdentities.get(normPath);
    if (existing) {
      excludedIdentities.set(normPath, {
        ...existing,
        title: existing.title ?? title,
        title_alias:
          existing.title_alias ?? (typeof excluded === "string" ? null : excluded.title_alias),
      });
      continue;
    }
    excludedIdentities.set(normPath, {
      relative_path: relPath,
      title,
      title_alias: typeof excluded === "string" ? null : excluded.title_alias,
    });
  }

  for (const excluded of excludedIdentities.values()) {
    const identityId = normalizeLinkRelPathKey(excluded.relative_path);
    excludedNormRelPaths.add(identityId);
    const stem = stemOfRelPath(excluded.relative_path);
    addIdentityId(excludedShortNameIds, stem, identityId);
    addIdentityId(excludedShortNameIds, normalizeTerm(excluded.title ?? ""), identityId);
    addIdentityId(excludedShortNameIds, normalizeTerm(excluded.title_alias ?? ""), identityId);
  }

  return {
    byNormRelPath,
    excludedNormRelPaths,
    activeShortNameIdentities,
    excludedShortNameIds,
    catalogComplete,
  };
}

function resolveSafeRelativeTarget(sourceRelPath: string, rawTargetPath: string): string | null {
  const cleaned = rawTargetPath.replace(/\\/g, "/").trim();
  if (!cleaned || cleaned.startsWith("/")) return null;
  const sourceDir = path.posix.dirname(sourceRelPath.replace(/\\/g, "/"));
  const joined = sourceDir === "." ? cleaned : path.posix.join(sourceDir, cleaned);
  const normalized = path.posix.normalize(joined);
  if (normalized === ".." || normalized.startsWith("../") || normalized.startsWith("/")) {
    return null;
  }
  return normalized;
}

function lookupByExplicitPath(
  catalog: LinkTargetCatalog,
  candidatePath: string,
): LinkTargetCatalogEntry | null {
  const withExt = candidatePath.toLowerCase().endsWith(".md")
    ? candidatePath
    : `${candidatePath}.md`;
  const keyWithExt = normalizeLinkRelPathKey(withExt);
  if (catalog.excludedNormRelPaths.has(keyWithExt)) return null;
  const direct = catalog.byNormRelPath.get(keyWithExt);
  if (direct) return direct;
  const keyExact = normalizeLinkRelPathKey(candidatePath);
  if (catalog.excludedNormRelPaths.has(keyExact)) return null;
  return catalog.byNormRelPath.get(keyExact) ?? null;
}

function resolveSubpath(
  entry: LinkTargetCatalogEntry,
  link: ExtractedDocumentLink,
): { readonly target_line: number | null; readonly target_subpath_missing: boolean } {
  if (!link.subpath_kind || !link.subpath) {
    return { target_line: null, target_subpath_missing: false };
  }
  if (link.subpath_kind === "block") {
    const line = entry.subpaths.blocks.get(link.subpath);
    return line !== undefined
      ? { target_line: line, target_subpath_missing: false }
      : { target_line: null, target_subpath_missing: true };
  }
  const line = entry.subpaths.headings.get(normalizeTerm(link.subpath));
  return line !== undefined
    ? { target_line: line, target_subpath_missing: false }
    : { target_line: null, target_subpath_missing: true };
}

export function resolveDocumentLinkTarget(
  sourceRelPath: string,
  link: ExtractedDocumentLink,
  catalog: LinkTargetCatalog,
): ResolvedLinkTarget {
  const unresolved: ResolvedLinkTarget = {
    status: "unresolved",
    target_document_id: null,
    target_relative_path: null,
    target_title: null,
    target_line: null,
    target_subpath_missing: false,
  };

  let matched: LinkTargetCatalogEntry | null = null;
  if (link.link_kind === "markdown") {
    const rel = resolveSafeRelativeTarget(sourceRelPath, link.target_path);
    if (!rel) return unresolved;
    matched = lookupByExplicitPath(catalog, rel);
    if (!matched) return unresolved;
  } else if (link.target_path.includes("/") || link.target_path.includes("\\")) {
    const cleaned = link.target_path.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
    const normalized = path.posix.normalize(cleaned);
    if (normalized === ".." || normalized.startsWith("../")) return unresolved;
    matched = lookupByExplicitPath(catalog, normalized);
    if (!matched) return unresolved;
  } else {
    if (!catalog.catalogComplete) {
      return { ...unresolved, status: "ambiguous" };
    }
    const shortName = stemOfRelPath(link.target_path);
    if (!shortName) return unresolved;
    const activeIdentityIds = new Set([
      ...(catalog.activeShortNameIdentities.get(shortName)?.keys() ?? []),
      ...(catalog.activeShortNameIdentities.get(normalizeTerm(link.target_path))?.keys() ?? []),
    ]);
    const excludedIdentityIds = new Set([
      ...(catalog.excludedShortNameIds.get(shortName) ?? []),
      ...(catalog.excludedShortNameIds.get(normalizeTerm(link.target_path)) ?? []),
    ]);
    const totalIdentities = activeIdentityIds.size + excludedIdentityIds.size;
    if (totalIdentities > 1) {
      return { ...unresolved, status: "ambiguous" };
    }
    if (activeIdentityIds.size !== 1) {
      return unresolved;
    }
    matched =
      catalog.activeShortNameIdentities.get(shortName)?.values().next().value ??
      catalog.activeShortNameIdentities.get(normalizeTerm(link.target_path))?.values().next()
        .value ??
      null;
    if (!matched) return unresolved;
  }

  const sub = resolveSubpath(matched, link);
  return {
    status: "resolved",
    target_document_id: matched.document_id,
    target_relative_path: matched.relative_path,
    target_title: matched.title,
    target_line: sub.target_line,
    target_subpath_missing: sub.target_subpath_missing,
  };
}
