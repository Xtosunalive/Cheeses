import type {
  ConceptGroupBy,
  ConceptGroupJump,
  ConceptStatusFilter,
  RelationType,
} from "@cheeses/shared";
import { RELATION_TYPES } from "@cheeses/shared";
import { useCallback, useEffect, useRef, useState } from "react";

export type PrimarySection = "concepts" | "graph" | "documents" | "settings";

/** 设置二级子页（ADR-056：单职责拆页；`语义编译` M9 上线，`MCP` M10 上线）。 */
export type SettingsPanel = "zones" | "privacy" | "models" | "logs" | "ai-discovery" | "mcp";

const SETTINGS_PANEL_SET: ReadonlySet<string> = new Set<SettingsPanel>([
  "zones",
  "privacy",
  "models",
  "logs",
  "ai-discovery",
  "mcp",
]);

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
  /** `dir`：组卡头目录直达深链（ADR-068 ⑩）；空串 / 缺省等价于不带参打开文档库。 */
  | { view: "documents"; dir?: string }
  | {
      view: "document-detail";
      documentId: string;
      line?: number;
      fromConceptId?: string;
      fromConceptName?: string;
    }
  | { view: "graph"; centerId?: string; relationType?: RelationType }
  | { view: "settings"; panel: SettingsPanel; zoneId?: string };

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
    const params = new URLSearchParams(queryPart);
    const dir = params.get("dir") || undefined;
    return { view: "documents", ...(dir ? { dir } : {}) };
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

  if (pathPart === "/settings" || pathPart.startsWith("/settings/")) {
    const rest = pathPart === "/settings" ? "" : pathPart.slice("/settings/".length);
    if (rest.startsWith("zones/")) {
      const zoneId = safeDecode(rest.slice("zones/".length));
      if (zoneId) {
        return { view: "settings", panel: "zones", zoneId };
      }
      return { view: "settings", panel: "zones" };
    }
    const panel = rest && SETTINGS_PANEL_SET.has(rest) ? (rest as SettingsPanel) : "models";
    return { view: "settings", panel };
  }

  return { view: "concepts" };
}

/**
 * 组卡头 `jump` 直达路由映射（ADR-068 ⑩ / AC-R12-04）：目标由服务端投影一次性解析，
 * 这里仅做 `ConceptGroupJump → AppRoute` 纯映射；根目录组空串前缀等价于不带参打开文档库。
 */
export function jumpToRoute(jump: ConceptGroupJump): AppRoute {
  switch (jump.kind) {
    case "domain":
      return { view: "settings", panel: "zones", zoneId: jump.domain_id };
    case "dir":
      return { view: "documents", ...(jump.dir_prefix ? { dir: jump.dir_prefix } : {}) };
    case "file":
      return { view: "document-detail", documentId: jump.doc_id };
  }
}

export function serializeRoute(route: AppRoute): string {
  switch (route.view) {
    case "concepts": {
      const params = new URLSearchParams();
      if (route.status && route.status !== "all") params.set("status", route.status);
      if (route.tag) params.set("tag", route.tag);
      // `group_by=domain`（默认视角）省略参数；旧 flat 分支已随 ADR-068 整链退役。
      if (route.groupBy && route.groupBy !== "domain") params.set("group_by", route.groupBy);
      if (route.q) params.set("q", route.q);
      const qs = params.toString();
      return qs ? `#/concepts?${qs}` : "#/concepts";
    }
    case "concept-pending":
      return `#/concepts/pending/${encodeURIComponent(route.pendingKey)}`;
    case "concept-detail":
      return `#/concepts/${encodeURIComponent(route.conceptId)}`;
    case "documents": {
      if (route.dir) return `#/documents?dir=${encodeURIComponent(route.dir)}`;
      return "#/documents";
    }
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
    case "settings":
      if (route.panel === "zones" && route.zoneId) {
        return `#/settings/zones/${encodeURIComponent(route.zoneId)}`;
      }
      return `#/settings/${route.panel}`;
  }
}

export function getPrimarySection(route: AppRoute): PrimarySection {
  if (route.view === "documents" || route.view === "document-detail") {
    return "documents";
  }
  if (route.view === "graph") {
    return "graph";
  }
  if (route.view === "settings") {
    return "settings";
  }
  return "concepts";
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
    typeof window !== "undefined" ? window.location.hash || "#/concepts" : "#/concepts",
  );
  const bypassHashGuardRef = useRef(false);
  const onExternalRef = useRef(options?.onExternalHashChange);
  onExternalRef.current = options?.onExternalHashChange;

  useEffect(() => {
    const onHashChange = () => {
      const nextHash = window.location.hash || "#/concepts";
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
          // 立即无痕复原地址栏为脏会话所在 hash，等待用户确认弹层裁决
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

export function buildRouteBreadcrumbs(input: {
  route: AppRoute;
  activeConceptTitle: string;
  activeDocumentPath: string;
  activeZoneName?: string;
  settingsPanelLabel: string;
  navigate: (next: AppRoute) => void;
}): Array<{ label: string; onClick?: () => void }> {
  const {
    route,
    activeConceptTitle,
    activeDocumentPath,
    activeZoneName,
    settingsPanelLabel,
    navigate,
  } = input;
  switch (route.view) {
    case "concepts":
      return [{ label: "概念库" }];
    case "concept-detail":
      return [
        { label: "概念库", onClick: () => navigate({ view: "concepts" }) },
        { label: activeConceptTitle || "概念详情" },
      ];
    case "concept-pending":
      return [
        { label: "概念库", onClick: () => navigate({ view: "concepts" }) },
        { label: activeConceptTitle || route.pendingKey },
      ];
    case "documents":
      return [{ label: "文档库" }];
    case "document-detail": {
      const segments = activeDocumentPath ? activeDocumentPath.split("/").filter(Boolean) : [];
      const dirSegments = segments.length > 1 ? segments.slice(0, -1) : [];
      if (dirSegments.length === 0) {
        return [{ label: "文档库", onClick: () => navigate({ view: "documents" }) }];
      }
      return [
        { label: "文档库", onClick: () => navigate({ view: "documents" }) },
        ...dirSegments.map((seg) => ({ label: seg })),
      ];
    }
    case "graph":
      return [{ label: "图谱" }];
    case "settings":
      if (route.panel === "zones" && route.zoneId) {
        return [
          { label: "设置", onClick: () => navigate({ view: "settings", panel: "models" }) },
          {
            label: settingsPanelLabel,
            onClick: () => navigate({ view: "settings", panel: "zones" }),
          },
          { label: activeZoneName || "知识域详情" },
        ];
      }
      return [
        { label: "设置", onClick: () => navigate({ view: "settings", panel: route.panel }) },
        { label: settingsPanelLabel },
      ];
  }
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
