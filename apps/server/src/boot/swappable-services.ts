import type { ServerServices } from "./library-runtime.js";

/**
 * 每库单服务热替换 Proxy（M36）：Hono 路由仅在启动时挂载一次，切换知识库时原子换绑底层实例。
 * 自 `boot/library-runtime.ts` 拆出以保持模块行数红线。
 */

function createServiceProxy<T extends object>(getTarget: () => T): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      const real = getTarget();
      const value = Reflect.get(real, prop, real);
      return typeof value === "function" ? value.bind(real) : value;
    },
    set(_target, prop, value) {
      const real = getTarget();
      return Reflect.set(real, prop, value, real);
    },
    has(_target, prop) {
      return Reflect.has(getTarget(), prop);
    },
    ownKeys() {
      return Reflect.ownKeys(getTarget());
    },
    getOwnPropertyDescriptor(_target, prop) {
      return Reflect.getOwnPropertyDescriptor(getTarget(), prop);
    },
    getPrototypeOf() {
      return Reflect.getPrototypeOf(getTarget());
    },
  });
}

const SWAPPABLE_SERVICE_KEYS: readonly (keyof ServerServices)[] = [
  "config",
  "collab",
  "auditChain",
  "bootstrapOwner",
  "authStack",
  "store",
  "command",
  "discoverer",
  "documents",
  "ontology",
  "conceptTypes",
  "aliasGlossary",
  "domains",
  "accessPolicy",
  "proposals",
  "activity",
  "triageQueue",
  "governanceProposals",
  "assist",
  "assistAdoption",
  "talosGate",
  "system",
  "changesCursor",
  "security",
  "ai",
  "discoveryPipeline",
  "discoveryJobRunner",
  "wikiDrafter",
  "search",
  "watcher",
  "localSecurity",
  "mcp",
  "org",
  "backup",
  "auditChainService",
  "documentLinkIndex",
  "documentReferences",
  "evidenceReadBack",
  "evidencePack",
  "evidenceHistorySupplement",
  "evidenceConsent",
  "evidenceOrganizeRunner",
  "passageRetrieval",
  "passageFollowups",
  "passageIssues",
];

export function createSwappableServices(getServices: () => ServerServices): ServerServices {
  const result = {} as Record<keyof ServerServices, unknown>;
  for (const key of SWAPPABLE_SERVICE_KEYS) {
    result[key] = createServiceProxy(() => getServices()[key] as object);
  }
  return result as unknown as ServerServices;
}
