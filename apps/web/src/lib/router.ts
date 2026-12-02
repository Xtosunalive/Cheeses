import { RELATION_TYPES, type RelationType } from "@cheeses/shared";
import { useCallback, useEffect, useState } from "react";

export type PrimarySection = "concepts" | "graph" | "documents";

export type AppRoute =
  | { view: "concepts" }
  | { view: "concept-detail"; conceptId: string }
  | { view: "concept-pending"; pendingKey: string }
  | { view: "documents" }
  | { view: "document-detail"; documentId: string }
  | { view: "graph"; centerId?: string; relationType?: RelationType };

const RELATION_TYPE_SET: ReadonlySet<string> = new Set<string>(RELATION_TYPES);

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
    return { view: "concepts" };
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
      return { view: "document-detail", documentId: id };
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
    case "concepts":
      return "#/concepts";
    case "concept-pending":
      return `#/concepts/pending/${encodeURIComponent(route.pendingKey)}`;
    case "concept-detail":
      return `#/concepts/${encodeURIComponent(route.conceptId)}`;
    case "documents":
      return "#/documents";
    case "document-detail":
      return `#/documents/${encodeURIComponent(route.documentId)}`;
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
