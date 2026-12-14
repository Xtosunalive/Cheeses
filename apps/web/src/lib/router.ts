import type {
  ConceptGroupBy,
  ConceptGroupJump,
  ConceptStatusFilter,
  RelationType,
} from "@cheeses/shared";
import { RELATION_TYPES } from "@cheeses/shared";
import { useCallback, useEffect, useRef, useState } from "react";

export type PrimarySection =
  | "search"
  | "sources"
  | "glossary"
  | "graph"
  | "settings"
  | "governance";

/** 设置二级子页（ADR-056 / ADR-090：撤除 `zones` 移入 `glossary`，保留 7 项）。 */
export type SettingsPanel =
  | "models"
  | "privacy"
  | "ai-discovery"
  | "mcp"
  | "org"
  | "backup"
  | "logs";

const SETTINGS_PANEL_SET: ReadonlySet<string> = new Set<SettingsPanel>([
  "models",
  "privacy",
  "ai-discovery",
  "mcp",
  "org",
  "backup",
  "logs",
]);

/** Glossary list filter state carried in the hash query (AC-R5-04 + ADR-090)。`ADR-095` 撤 `unassigned`：旧链接回落「全部概念」。 */
interface GlossaryRouteFilters {
  domain?: string;
  pending?: boolean;
  status?: ConceptStatusFilter;
  tag?: string;
  groupBy?: ConceptGroupBy;
  q?: string;
}

export type AppRoute =
  | { view: "search"; q?: string }
  | ({ view: "glossary" } & GlossaryRouteFilters)
  | { view: "concept-detail"; conceptId: string }
  | { view: "concept-pending"; pendingKey: string }
  /** `dir`：组卡头目录直达深链（ADR-068 ⑩）；空串 / 缺省等价于不带参打开数据源。 */
  | { view: "sources"; dir?: string }
  | {
      view: "source-detail";
      documentId: string;
      line?: number;
      fromConceptId?: string;
      fromConceptName?: string;
    }
  | { view: "graph"; centerId?: string; relationType?: RelationType }
  | { view: "settings"; panel: SettingsPanel }
  | { view: "governance"; tab?: "mine" | "steward" };

const RELATION_TYPE_SET: ReadonlySet<string> = new Set<string>(RELATION_TYPES);
const CONCEPT_STATUS_SET: ReadonlySet<string> = new Set<string>([
  "all",
  "pending",
  "certified",
  "invalid",
]);
/** `group_by` 仅 3 分组视角（ADR-068 ②：弃平铺，默认 `domain`；旧 `flat` 链接回落默认）。 */
const CONCEPT_GROUP_BY_SET: ReadonlySet<string> = new Set<string>(["domain", "dir", "file"]);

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

  if (pathPart === "/search") {
    const params = new URLSearchParams(queryPart);
    const q = params.get("q") || undefined;
    return { view: "search", ...(q ? { q } : {}) };
  }

  if (pathPart === "" || pathPart === "/" || pathPart === "/glossary") {
    const params = new URLSearchParams(queryPart);
    const domain = params.get("domain") || undefined;
    const pending = params.get("pending") === "1" ? true : undefined;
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
    return { view: "glossary", domain, pending, status, tag, groupBy, q };
  }

  if (pathPart.startsWith("/glossary/pending/")) {
    const key = safeDecode(pathPart.slice("/glossary/pending/".length));
    if (key) {
      return { view: "concept-pending", pendingKey: key };
    }
    return { view: "glossary" };
  }

  if (pathPart.startsWith("/glossary/")) {
    const id = safeDecode(pathPart.slice("/glossary/".length));
    if (id) {
      return { view: "concept-detail", conceptId: id };
    }
    return { view: "glossary" };
  }

  if (pathPart === "/sources") {
    const params = new URLSearchParams(queryPart);
    const dir = params.get("dir") || undefined;
    return { view: "sources", ...(dir ? { dir } : {}) };
  }

  if (pathPart.startsWith("/sources/")) {
    const id = safeDecode(pathPart.slice("/sources/".length));
    if (id) {
      const params = new URLSearchParams(queryPart);
      const rawLine = params.get("line");
      const parsedLine = rawLine ? Number.parseInt(rawLine, 10) : Number.NaN;
      const line = Number.isFinite(parsedLine) && parsedLine > 0 ? parsedLine : undefined;
      const fromConceptId = params.get("from_concept") || undefined;
      const fromConceptName = params.get("from_name") || undefined;
      return {
        view: "source-detail",
        documentId: id,
        ...(line ? { line } : {}),
        ...(fromConceptId ? { fromConceptId } : {}),
        ...(fromConceptName ? { fromConceptName } : {}),
      };
    }
    return { view: "sources" };
  }

  if (pathPart === "/graph") {
    const params = new URLSearchParams(queryPart);
    const center = params.get("center") || undefined;
    const relRaw = params.get("relation_type") || undefined;
    const relationType =
      relRaw && RELATION_TYPE_SET.has(relRaw) ? (relRaw as RelationType) : undefined;
    return { view: "graph", centerId: center, relationType };
  }

  if (pathPart === "/settings" || pathPart.startsWith("/settings/")) {
    const rest = pathPart === "/settings" ? "" : pathPart.slice("/settings/".length);
    const panel = rest && SETTINGS_PANEL_SET.has(rest) ? (rest as SettingsPanel) : "models";
    return { view: "settings", panel };
  }

  if (pathPart === "/governance") {
    const params = new URLSearchParams(queryPart);
    const tabRaw = params.get("tab");
    const tab = tabRaw === "mine" || tabRaw === "steward" ? tabRaw : undefined;
    return { view: "governance", ...(tab ? { tab } : {}) };
  }

  return { view: "glossary" };
}

/**
 * 组卡头 `jump` 直达路由映射（ADR-068 ⑩ / ADR-090）：
 * 域组直达 `#/glossary?domain=<id>`，目录组直达 `#/sources?dir=<prefix>`，文件组直达 `#/sources/:id`。
 */
export function jumpToRoute(jump: ConceptGroupJump): AppRoute {
  switch (jump.kind) {
    case "domain":
      return { view: "glossary", domain: jump.domain_id };
    case "dir":
      return { view: "sources", ...(jump.dir_prefix ? { dir: jump.dir_prefix } : {}) };
    case "file":
      return { view: "source-detail", documentId: jump.doc_id };
  }
}

export function serializeRoute(route: AppRoute): string {
  switch (route.view) {
    case "search": {
      if (route.q) return `#/search?q=${encodeURIComponent(route.q)}`;
      return "#/search";
    }
    case "glossary": {
      const params = new URLSearchParams();
      if (route.domain) params.set("domain", route.domain);
      if (route.pending) params.set("pending", "1");
      if (route.status && route.status !== "all") params.set("status", route.status);
      if (route.tag) params.set("tag", route.tag);
      if (route.groupBy && route.groupBy !== "domain") params.set("group_by", route.groupBy);
      if (route.q) params.set("q", route.q);
      const qs = params.toString();
      return qs ? `#/glossary?${qs}` : "#/glossary";
    }
    case "concept-pending":
      return `#/glossary/pending/${encodeURIComponent(route.pendingKey)}`;
    case "concept-detail":
      return `#/glossary/${encodeURIComponent(route.conceptId)}`;
    case "sources": {
      if (route.dir) return `#/sources?dir=${encodeURIComponent(route.dir)}`;
      return "#/sources";
    }
    case "source-detail": {
      const params = new URLSearchParams();
      if (route.line && route.line > 0) params.set("line", String(route.line));
      if (route.fromConceptId) params.set("from_concept", route.fromConceptId);
      if (route.fromConceptName) params.set("from_name", route.fromConceptName);
      const qs = params.toString();
      const base = `#/sources/${encodeURIComponent(route.documentId)}`;
      return qs ? `${base}?${qs}` : base;
    }
    case "graph": {
      const params = new URLSearchParams();
      if (route.centerId) params.set("center", route.centerId);
      if (route.relationType) params.set("relation_type", route.relationType);
      const qs = params.toString();
      return qs ? `#/graph?${qs}` : "#/graph";
    }
    case "settings":
      return `#/settings/${route.panel}`;
    case "governance":
      return route.tab ? `#/governance?tab=${route.tab}` : "#/governance";
  }
}

export function glossaryRouteToScope(
  route: Extract<AppRoute, { view: "glossary" }>,
): { kind: "domain"; domainId: string } | { kind: "pending" } | { kind: "all" } {
  if (route.domain) return { kind: "domain", domainId: route.domain };
  if (route.pending) return { kind: "pending" };
  return { kind: "all" };
}

export function glossaryScopeToRoute(next: {
  scope: { kind: "domain"; domainId: string } | { kind: "pending" } | { kind: "all" };
  status: ConceptStatusFilter;
  tag: string;
  groupBy: ConceptGroupBy;
  q: string;
}): AppRoute {
  return {
    view: "glossary",
    ...(next.scope.kind === "domain" ? { domain: next.scope.domainId } : {}),
    ...(next.scope.kind === "pending" ? { pending: true } : {}),
    status: next.status,
    tag: next.tag || undefined,
    groupBy: next.groupBy !== "domain" ? next.groupBy : undefined,
    q: next.q.trim() || undefined,
  };
}

export function primarySectionToRoute(section: PrimarySection): AppRoute {
  switch (section) {
    case "search":
      return { view: "search" };
    case "sources":
      return { view: "sources" };
    case "glossary":
      return { view: "glossary" };
    case "graph":
      return { view: "graph" };
    case "settings":
      return { view: "settings", panel: "models" };
    case "governance":
      return { view: "governance" };
  }
}

export function getPrimarySection(route: AppRoute): PrimarySection {
  if (route.view === "search") {
    return "search";
  }
  if (route.view === "sources" || route.view === "source-detail") {
    return "sources";
  }
  if (route.view === "graph") {
    return "graph";
  }
  if (route.view === "settings") {
    return "settings";
  }
  if (route.view === "governance") {
    return "governance";
  }
  return "glossary";
}

export interface HashRouterOptions {
  /**
   * 外部 hash 变化（浏览器前进/后退）守卫（AC-R7-07）：返回 true 表示本次变更已被
   * 拦截（路由暂时回退到当前已提交 hash），由调用方在用户确认后调用 `commit()` 放行。
   */
  onExternalHashChange?: (nextRoute: AppRoute, commit: () => void) => boolean;
}

export function useHashRouter(options?: HashRouterOptions): {
  route: AppRoute;
  navigate: (next: AppRoute) => void;
} {
  const [route, setRoute] = useState<AppRoute>(() =>
    parseHashRoute(typeof window !== "undefined" ? window.location.hash : ""),
  );
  const committedHashRef = useRef<string>(
    typeof window !== "undefined" ? window.location.hash || "#/glossary" : "#/glossary",
  );
  const bypassHashGuardRef = useRef(false);
  const onExternalRef = useRef(options?.onExternalHashChange);
  onExternalRef.current = options?.onExternalHashChange;

  useEffect(() => {
    const onHashChange = () => {
      const nextHash = window.location.hash || "#/glossary";
      if (bypassHashGuardRef.current) {
        bypassHashGuardRef.current = false;
        committedHashRef.current = nextHash;
        setRoute(parseHashRoute(nextHash));
        return;
      }
      const nextRoute = parseHashRoute(nextHash);
      const prevHash = committedHashRef.current;
      if (onExternalRef.current && nextHash !== prevHash) {
        const blocked = onExternalRef.current(nextRoute, () => {
          bypassHashGuardRef.current = true;
          committedHashRef.current = nextHash;
          if (window.location.hash !== nextHash) {
            window.location.hash = nextHash;
          } else {
            bypassHashGuardRef.current = false;
            setRoute(nextRoute);
          }
        });
        if (blocked) {
          window.history.replaceState(null, "", prevHash);
          return;
        }
      }
      committedHashRef.current = nextHash;
      setRoute(nextRoute);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const navigate = useCallback((next: AppRoute) => {
    const targetHash = serializeRoute(next);
    committedHashRef.current = targetHash;
    if (window.location.hash === targetHash) {
      setRoute(next);
      return;
    }
    bypassHashGuardRef.current = true;
    window.location.hash = targetHash;
  }, []);

  return { route, navigate };
}

export { buildRouteBreadcrumbs } from "./router-breadcrumbs";

const DETAIL_VIEW_SET: ReadonlySet<AppRoute["view"]> = new Set([
  "concept-detail",
  "concept-pending",
]);

/**
 * Remembers the last non-detail route while a concept detail page is open, so
 * `← 返回上一页` can restore the origin page with its original filter state.
 */
export function useOriginRoute(route: AppRoute): AppRoute {
  const originRef = useRef<AppRoute>({ view: "glossary" });

  useEffect(() => {
    if (!DETAIL_VIEW_SET.has(route.view)) {
      originRef.current = route;
    }
  }, [route]);

  return originRef.current;
}
