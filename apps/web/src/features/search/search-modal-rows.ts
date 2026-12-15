import type { AppRoute } from "@/lib/router";
import type { SearchConceptHit, SearchDocumentHit, SearchResponse } from "@cheeses/shared";

export interface SearchRow {
  key: string;
  kind: "concept" | "document";
  id: string;
  title: string;
  detailLine: string;
  /** v2.0 M18（R18）：命中对象归属作者 user_id（待确认候选/文档；certified 与无主为 null）。 */
  authorUserId: string | null;
  snippet: string;
  route: AppRoute;
}

export function conceptRow(hit: SearchConceptHit): SearchRow {
  const route: AppRoute = hit.pending_key
    ? { view: "concept-pending", pendingKey: hit.pending_key }
    : { view: "concept-detail", conceptId: hit.id };
  const detailLine =
    hit.aliases.length > 0
      ? `别名：${hit.aliases.join("、")}`
      : hit.match_field !== "name" && hit.summary
        ? hit.summary
        : hit.certification === "pending"
          ? "待确认候选"
          : "";
  const snippet =
    hit.match_field === "name" && hit.summary.trim() ? hit.summary.trim() : hit.snippet;
  return {
    key: `concept-${hit.pending_key ?? hit.id}`,
    kind: "concept",
    id: hit.pending_key ?? hit.id,
    title: hit.name,
    detailLine,
    authorUserId: hit.owner_user_id ?? null,
    snippet,
    route,
  };
}

export function documentRow(hit: SearchDocumentHit): SearchRow {
  const lineMatch = hit.locator ? /^L(\d+)$/i.exec(hit.locator) : null;
  const parsedLine = lineMatch?.[1] ? Number.parseInt(lineMatch[1], 10) : undefined;
  return {
    key: `document-${hit.id}`,
    kind: "document",
    id: hit.id,
    title: hit.title || hit.relative_path,
    detailLine: hit.locator ? `${hit.relative_path}（${hit.locator}）` : hit.relative_path,
    authorUserId: hit.author_user_id ?? null,
    snippet: hit.snippet,
    route: {
      view: "source-detail",
      documentId: hit.id,
      ...(parsedLine ? { line: parsedLine } : {}),
    },
  };
}

export function buildSearchRows(results: SearchResponse | null): SearchRow[] {
  if (!results) return [];
  return [...results.concepts.map(conceptRow), ...results.documents.map(documentRow)];
}

export function stepActiveIndex(current: number, total: number, direction: 1 | -1): number {
  if (total <= 0) return 0;
  return (current + direction + total) % total;
}
