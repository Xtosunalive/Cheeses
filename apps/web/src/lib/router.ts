import { useCallback, useEffect, useRef, useState } from "react";
import { type AppRoute, parseHashRoute, serializeRoute } from "./router-codec";

export type { AppRoute, PrimarySection, SettingsPanel } from "./router-codec";
export {
  getPrimarySection,
  glossaryRouteToScope,
  glossaryScopeToRoute,
  jumpToRoute,
  parseHashRoute,
  primarySectionToRoute,
  serializeRoute,
} from "./router-codec";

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
