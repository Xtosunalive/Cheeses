import type { ConceptGroupBy, ConceptStatusFilter, RelationType } from "@cheeses/shared";
import { RELATION_TYPES } from "@cheeses/shared";
import { useCallback, useEffect, useRef, useState } from "react";

export type PrimarySection = "concepts" | "graph" | "documents";

/** Concept list filter state carried in the hash query (AC-R5-04 origin memory). */
interface ConceptsRouteFilters {
  status?: ConceptStatusFilter;
  tag?: string;
  groupBy?: ConceptGroupBy;
  q?: string;
}

export type AppRoute =
  | ({ view: "concepts" } & ConceptsRouteFilters)
  | { view: "concept-detail"; conceptId: string }
  | { view: "concept-pending"; pendingKey: string }
  | { view: "documents" }
  | {
      view: "document-detail";
      documentId: string;
      line?: number;
      fromConceptId?: string;
      fromConceptName?: string;
    }
  | { view: "graph"; centerId?: string; relationType?: RelationType };

const RELATION_TYPE_SET: ReadonlySet<string> = new Set<string>(RELATION_TYPES);
const CONCEPT_STATUS_SET: ReadonlySet<string> = new Set<string>([
  "all",
  "pending",
  "certified",
  "invalid",
]);
const CONCEPT_GROUP_BY_SET: ReadonlySet<string> = new Set<string>([
  "flat",
  "domain",
  "dir",
  "file",
]);

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function parseHashRoute(rawHash: string): AppRoute {
  const cleaned = rawHash.replace(/^#/, "");
  const [pathPartRaw, queryPart = ""] = cleaned.split("?");
  const pathPart = (pathPartRaw ?? "").replace(/\/+$/, "");

  if (pathPart === "" || pathPart === "/" || pathPart === "/concepts") {
    const params = new URLSearchParams(queryPart);
    const statusRaw = params.get("status") || undefined;
    const tag = params.get("tag") || undefined;
    const groupByRaw = params.get("group_by") || undefined;
    const q = params.get("q") || undefined;
    const status =
      statusRaw && CONCEPT_STATUS_SET.has(statusRaw)
        ? (statusRaw as ConceptStatusFilter)
        : undefined;
    const groupBy =
      groupByRaw && CONCEPT_GROUP_BY_SET.has(groupByRaw)
        ? (groupByRaw as ConceptGroupBy)
        : undefined;
    return { view: "concepts", status, tag, groupBy, q };
  }

  if (pathPart.startsWith("/concepts/pending/")) {
    const key = safeDecode(pathPart.slice("/concepts/pending/".length));
    if (key) {
      return { view: "concept-pending", pendingKey: key };
    }
    return { view: "concepts" };
  }

  if (pathPart.startsWith("/concepts/")) {
    const id = safeDecode(pathPart.slice("/concepts/".length));
    if (id) {
      return { view: "concept-detail", conceptId: id };
    }
    return { view: "concepts" };
  }

  if (pathPart === "/documents") {
    return { view: "documents" };
  }

  if (pathPart.startsWith("/documents/")) {
    const id = safeDecode(pathPart.slice("/documents/".length));
    if (id) {
      const params = new URLSearchParams(queryPart);
      const rawLine = params.get("line");
      const parsedLine = rawLine ? Number.parseInt(rawLine, 10) : Number.NaN;
      const line = Number.isFinite(parsedLine) && parsedLine > 0 ? parsedLine : undefined;
      const fromConceptId = params.get("from_concept") || undefined;
      const fromConceptName = params.get("from_name") || undefined;
      return {
        view: "document-detail",
        documentId: id,
        ...(line ? { line } : {}),
        ...(fromConceptId ? { fromConceptId } : {}),
        ...(fromConceptName ? { fromConceptName } : {}),
      };
    }
    return { view: "documents" };
  }

  if (pathPart === "/graph") {
    const params = new URLSearchParams(queryPart);
    const center = params.get("center") || undefined;
    const relRaw = params.get("relation_type") || undefined;
    const relationType =
      relRaw && RELATION_TYPE_SET.has(relRaw) ? (relRaw as RelationType) : undefined;
    return { view: "graph", centerId: center, relationType };
  }

  return { view: "concepts" };
}

export function serializeRoute(route: AppRoute): string {
  switch (route.view) {
    case "concepts": {
      const params = new URLSearchParams();
      if (route.status && route.status !== "all") params.set("status", route.status);
      if (route.tag) params.set("tag", route.tag);
      if (route.groupBy && route.groupBy !== "flat") params.set("group_by", route.groupBy);
      if (route.q) params.set("q", route.q);
      const qs = params.toString();
      return qs ? `#/concepts?${qs}` : "#/concepts";
    }
    case "concept-pending":
      return `#/concepts/pending/${encodeURIComponent(route.pendingKey)}`;
    case "concept-detail":
      return `#/concepts/${encodeURIComponent(route.conceptId)}`;
    case "documents":
      return "#/documents";
    case "document-detail": {
      const params = new URLSearchParams();
      if (route.line && route.line > 0) params.set("line", String(route.line));
      if (route.fromConceptId) params.set("from_concept", route.fromConceptId);
      if (route.fromConceptName) params.set("from_name", route.fromConceptName);
      const qs = params.toString();
      const base = `#/documents/${encodeURIComponent(route.documentId)}`;
      return qs ? `${base}?${qs}` : base;
    }
    case "graph": {
      const params = new URLSearchParams();
      if (route.centerId) params.set("center", route.centerId);
      if (route.relationType) params.set("relation_type", route.relationType);
      const qs = params.toString();
      return qs ? `#/graph?${qs}` : "#/graph";
    }
  }
}

export function getPrimarySection(route: AppRoute): PrimarySection {
  if (route.view === "documents" || route.view === "document-detail") {
    return "documents";
  }
  if (route.view === "graph") {
    return "graph";
  }
  return "concepts";
}

export function useHashRouter(): {
  route: AppRoute;
  navigate: (next: AppRoute) => void;
} {
  const [route, setRoute] = useState<AppRoute>(() =>
    parseHashRoute(typeof window !== "undefined" ? window.location.hash : ""),
  );

  useEffect(() => {
    const onHashChange = () => {
      setRoute(parseHashRoute(window.location.hash));
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const navigate = useCallback((next: AppRoute) => {
    const targetHash = serializeRoute(next);
    if (window.location.hash === targetHash) {
      setRoute(next);
      return;
    }
    window.location.hash = targetHash;
  }, []);

  return { route, navigate };
}

const DETAIL_VIEW_SET: ReadonlySet<AppRoute["view"]> = new Set([
  "concept-detail",
  "concept-pending",
]);

/**
 * Remembers the last non-detail route while a concept detail page is open, so
 * `← 返回上一页` can restore the origin page with its original filter state
 * (list tab / document detail / focused graph). Falls back to the concept list
 * when the detail page was opened directly from a URL (AC-R5-04).
 */
export function useOriginRoute(route: AppRoute): AppRoute {
  const originRef = useRef<AppRoute>({ view: "concepts" });

  useEffect(() => {
    if (!DETAIL_VIEW_SET.has(route.view)) {
      originRef.current = route;
    }
  }, [route]);

  return originRef.current;
}
