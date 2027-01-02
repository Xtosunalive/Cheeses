import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type AuthMode,
  CHEESES_ACTIVE_LIBRARY_HEADER,
  CHEESES_LIBRARY_ID_HEADER,
  CheesesError,
  type LibraryEntry,
  type MountDemoLibraryResponse,
  type SwitchLibraryResponse,
  createErrorEnvelope,
  isLibraryScopedWriteRequest,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ZodError } from "zod";
import { type ServerConfig, isLoopbackHost } from "./boot/config.js";
import { zodErrorEnvelope } from "./boot/error-format.js";
import {
  type LibraryRuntime,
  type ServerServices,
  createLibraryRuntime,
  createSwappableServices,
} from "./boot/library-runtime.js";
import { type LibrarySwitchGate, createLibrarySwitchGate } from "./boot/library-switch-gate.js";
import { runStartupLifecycleSweep } from "./boot/lifecycle-sweep.js";
import { loadLocalMounts } from "./boot/local-mounts.js";
import {
  createRequestContextMiddleware,
  finalizeErrorEnvelope,
} from "./boot/request-context-middleware.js";
import {
  buildTargetServerConfig,
  closeRuntimeSafe,
  mountDemoLibraryTransition,
} from "./boot/runtime-lifecycle.js";
import { createWelcomeMiddleware } from "./boot/welcome-middleware.js";
import type { CollabSqliteEngine } from "./core/collab-sqlite-ops.js";
import { LibraryRegistry } from "./core/library-registry.js";
import type { ReadModelStore } from "./core/read-model.js";
import type { DiscovererPort } from "./domains/discovery/index.js";
import { LibraryControlService } from "./domains/system/index.js";
import { createAiRoutes } from "./routes/ai.js";
import { createAuditRoutes } from "./routes/audit.js";
import { createAuthRoutes } from "./routes/auth.js";
import { createBackupRoutes } from "./routes/backup.js";
import { createConceptRoutes } from "./routes/concepts.js";
import { createDocumentRoutes } from "./routes/documents.js";
import { createDomainRoutes } from "./routes/domains.js";
import { createGovernanceRoutes } from "./routes/governance.js";
import { createGraphRoutes } from "./routes/graph.js";
import type { AppEnv } from "./routes/helpers.js";
import { createLibraryRoutes } from "./routes/libraries.js";
import { createMcpPreviewRoutes } from "./routes/mcp-preview.js";
import { createMcpTokenRoutes } from "./routes/mcp-tokens.js";
import { createMcpRoutes } from "./routes/mcp.js";
import { createAuthMiddleware } from "./routes/middleware/auth.js";
import { createOntologyRoutes } from "./routes/ontology.js";
import { createOrgRoutes } from "./routes/org.js";
import { createPassagesRoutes } from "./routes/passages.js";
import { createRelationRoutes } from "./routes/relations.js";
import { createSearchRoutes } from "./routes/search.js";
import { createSettingsRoutes } from "./routes/settings.js";
import { createSummaryRoutes } from "./routes/summary.js";
import { createSystemRoutes } from "./routes/system.js";

export type { ServerServices } from "./boot/library-runtime.js";

export interface CreateAppOptions {
  /** 允许在 Welcome 模式下省略（须同时传入 `config.welcomeMode === true` 且满足回环非代理免登录）。 */
  readonly libraryRealDir?: string;
  readonly registryPath?: string;
  readonly store?: ReadModelStore;
  readonly discoverer?: DiscovererPort;
  /** 初始实时监听偏好（来自 `.cheeses/local-mounts.yaml`，默认 true；start 由组合根在 boot 同步后调用）。 */
  readonly watcherEnabled?: boolean;
  readonly config?: ServerConfig;
  readonly authMode?: AuthMode;
  readonly collab?: CollabSqliteEngine;
  readonly bootstrapToken?: string;
  /** 是否获取跨进程库级排他锁 `.cheeses/server.lock`（`index.ts` 生产入口开启）。 */
  readonly lockLibrary?: boolean;
}

function buildHonoApp(
  services: ServerServices,
  libraryControl: LibraryControlService,
  switchGate: LibrarySwitchGate,
  isWelcomeMode: () => boolean,
) {
  const s = services;
  const base = new Hono<AppEnv>();

  // 固定中间件顺序（契约 06 §三 12）：安全头 -> RequestContext -> 回环/认证门禁 -> WelcomeMiddleware
  base.use("*", async (c, next) => {
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "no-referrer");
    await next();
  });
  base.use("*", createRequestContextMiddleware());
  base.use("*", createAuthMiddleware(services.authStack, { isWelcomeMode }));
  base.use("*", createWelcomeMiddleware(isWelcomeMode));
  base.use("*", async (c, next) => {
    const activeLibraryId = isWelcomeMode() ? null : libraryControl.list().active_library_id;
    if (activeLibraryId) {
      c.header(CHEESES_ACTIVE_LIBRARY_HEADER, activeLibraryId);
    }
    if (isLibraryScopedWriteRequest(c.req.method, c.req.path)) {
      await switchGate.runWrite(async () => {
        const currentActiveId = libraryControl.list().active_library_id;
        const expectedLibraryId = c.req.header(CHEESES_LIBRARY_ID_HEADER)?.trim();
        if (expectedLibraryId && expectedLibraryId !== currentActiveId) {
          throw new CheesesError(
            409,
            "ACTIVE_LIBRARY_CHANGED",
            "当前服务已切换至其他知识库，本次写入已拦截，请先保存草稿后刷新页面。",
            {
              remediation:
                "请复制或暂存当前未保存内容，刷新页面同步到最新知识库后再决定是否重新提交。",
            },
          );
        }
        await next();
      });
    } else {
      await next();
    }
    const latestActiveId = isWelcomeMode() ? null : libraryControl.list().active_library_id;
    if (latestActiveId) {
      c.header(CHEESES_ACTIVE_LIBRARY_HEADER, latestActiveId);
    }
  });

  base.onError((err, c) => {
    if (err instanceof CheesesError) {
      return c.json(finalizeErrorEnvelope(err.toEnvelope()), err.status as ContentfulStatusCode);
    }

    if (err instanceof ZodError) {
      return c.json(finalizeErrorEnvelope(zodErrorEnvelope(err)), 422);
    }

    return c.json(
      finalizeErrorEnvelope(
        createErrorEnvelope("INTERNAL_ERROR", "服务器内部错误，请稍后重试。", {
          remediation: "如问题持续，请检查服务端日志与知识库真身文件完整性。",
        }),
      ),
      500,
    );
  });

  base.notFound(() => {
    return new Response(
      JSON.stringify(
        finalizeErrorEnvelope(
          createErrorEnvelope("NOT_FOUND", "未找到接口路由，请检查请求方法与路径是否正确。"),
        ),
      ),
      {
        status: 404,
        headers: { "content-type": "application/json; charset=utf-8" },
      },
    );
  });

  const app = base
    .route("/", createSystemRoutes(s.system, s.documents, s.security, s.changesCursor))
    .route("/", createLibraryRoutes(libraryControl))
    .route("/", createDocumentRoutes(s.documents, s.documentReferences))
    .route("/", createSettingsRoutes(s.ontology, s.documents, s.watcher, s.accessPolicy))
    .route("/", createDomainRoutes(s.domains, s.documents))
    .route("/", createOntologyRoutes(s.conceptTypes, s.aliasGlossary))
    .route("/", createAiRoutes(s.ai))
    .route("/", createConceptRoutes(s.ontology, s.activity, s.talosGate))
    .route("/", createRelationRoutes(s.ontology, s.talosGate))
    .route("/", createGovernanceRoutes(s.triageQueue, s.governanceProposals))
    .route("/", createGraphRoutes(s.ontology))
    .route("/", createSearchRoutes(s.search))
    .route("/", createMcpRoutes(s.mcp, s.config))
    .route("/", createMcpPreviewRoutes(s.mcp))
    .route(
      "/",
      createMcpTokenRoutes({
        collab: s.collab,
        auditChain: s.auditChain,
        localSecurity: s.localSecurity,
        mcp: s.mcp,
        domains: s.domains,
      }),
    )
    .route("/", createAuthRoutes(s.authStack, s.collab, s.auditChain))
    .route("/", createOrgRoutes(s.org))
    .route("/", createBackupRoutes(s.backup))
    .route("/", createAuditRoutes(s.auditChainService))
    .route("/", createPassagesRoutes(s.passageRetrieval, s.passageFollowups, s.passageIssues))
    .route("/", createSummaryRoutes(s.summaryProjection, s.summaryOnDemand));

  return app;
}

export function createApp(options: CreateAppOptions) {
  const resolvedRegistryPath =
    options.registryPath?.trim() ||
    process.env.CHEESES_LIBRARY_REGISTRY_PATH?.trim() ||
    path.join(os.tmpdir(), `cheeses-test-registry-${crypto.randomUUID()}.json`);
  const registry = new LibraryRegistry(resolvedRegistryPath);

  const getLibraryId = () => registry.getState().active_library_id ?? "default";
  const isDemoProvider = () => registry.getActiveLibrary()?.is_demo === true;

  let currentRuntime: LibraryRuntime | null = null;
  let bootBaseConfig: ServerConfig;

  const rawDir = options.libraryRealDir?.trim();
  if (rawDir) {
    const libraryRealDir = fs.realpathSync(rawDir);
    registry.ensureRegisteredAndActive(libraryRealDir);
    const boundLibraryId = registry.getState().active_library_id ?? "default";
    currentRuntime = createLibraryRuntime(libraryRealDir, {
      ...options,
      getLibraryId,
      libraryId: boundLibraryId,
      isDemoProvider,
    });
    bootBaseConfig = currentRuntime.services.config;
  } else {
    const cfg = options.config;
    if (
      !cfg?.welcomeMode ||
      cfg.authMode !== "disabled_local_only" ||
      cfg.trustProxy ||
      !isLoopbackHost(cfg.host)
    ) {
      throw new CheesesError(
        500,
        "CONFIG_ERROR",
        "未提供知识库目录且不满足无库 Welcome 模式安全条件，服务已拒绝启动（fail-closed）。",
      );
    }
    bootBaseConfig = cfg;
  }

  const isWelcomeMode = () => currentRuntime === null;
  const hasActiveRuntime = () => currentRuntime !== null;
  const getActiveStore = () => currentRuntime?.services.store ?? null;

  const services = createSwappableServices(() => {
    if (!currentRuntime) {
      throw new CheesesError(
        503,
        "LIBRARY_NOT_SELECTED",
        "尚未选择本地笔记目录，请先打开自有目录或体验示例笔记。",
      );
    }
    return currentRuntime.services;
  });

  let switchChain: Promise<unknown> = Promise.resolve();
  const switchGate = createLibrarySwitchGate();

  const prepareTargetRuntime = async (
    targetRoot: string,
    targetId: string,
  ): Promise<LibraryRuntime> => {
    const baseConfig = currentRuntime ? currentRuntime.services.config : bootBaseConfig;
    const nextConfig = buildTargetServerConfig(baseConfig, targetRoot);
    const nextWatcherEnabled =
      options.watcherEnabled === false ? false : loadLocalMounts(targetRoot).watcherEnabled;

    const nextRuntime = createLibraryRuntime(targetRoot, {
      config: nextConfig,
      watcherEnabled: nextWatcherEnabled,
      discoverer: options.discoverer,
      bootstrapToken: options.bootstrapToken,
      getLibraryId,
      libraryId: targetId,
      lockLibrary: options.lockLibrary,
      isDemoProvider,
    });
    try {
      await nextRuntime.services.system.initializeOnBoot();
      await runStartupLifecycleSweep({
        store: nextRuntime.services.store,
        collab: nextRuntime.services.collab,
        auditChain: nextRuntime.services.auditChain,
      });
      if (nextRuntime.services.watcher.isEnabled()) {
        await nextRuntime.services.watcher.start();
      }
      return nextRuntime;
    } catch (err) {
      await closeRuntimeSafe(nextRuntime, registry, getActiveStore);
      throw err;
    }
  };

  const performSwitch = async (targetId: string): Promise<SwitchLibraryResponse> =>
    switchGate.runSwitch(async (waitForWritesIdle) => {
      const target = registry.validateTargetForSwitch(targetId);
      if (currentRuntime !== null && targetId === registry.getState().active_library_id) {
        const updated = registry.markActive(targetId);
        return { active_library_id: targetId, library: updated };
      }

      await waitForWritesIdle();
      if (currentRuntime) {
        await currentRuntime.services.command.runExclusive(async () => {});
      }

      const nextRuntime = await prepareTargetRuntime(target.root_path, targetId);
      let activeEntry: LibraryEntry;
      try {
        activeEntry = registry.markActive(targetId);
      } catch (err) {
        await closeRuntimeSafe(nextRuntime, registry, getActiveStore);
        throw err;
      }

      const prevRuntime = currentRuntime;
      currentRuntime = nextRuntime;
      if (prevRuntime) {
        await closeRuntimeSafe(prevRuntime, registry, getActiveStore);
      }
      return { active_library_id: targetId, library: activeEntry };
    });

  const performMountDemo = async (): Promise<MountDemoLibraryResponse> =>
    switchGate.runSwitch((waitForWritesIdle) =>
      mountDemoLibraryTransition({
        resolvedRegistryPath,
        registry,
        getCurrentRuntime: () => currentRuntime,
        setCurrentRuntime: (next) => {
          currentRuntime = next;
        },
        getActiveStore,
        prepareTargetRuntime,
        waitForWritesIdle,
      }),
    );

  const switchLibrary = (targetId: string): Promise<SwitchLibraryResponse> => {
    const run = switchChain.then(() => performSwitch(targetId));
    switchChain = run.catch(() => undefined);
    return run;
  };

  const mountDemoLibrary = (): Promise<MountDemoLibraryResponse> => {
    const run = switchChain.then(() => performMountDemo());
    switchChain = run.catch(() => undefined);
    return run;
  };

  const libraryControl = new LibraryControlService(registry, switchLibrary, mountDemoLibrary);
  const app = buildHonoApp(services, libraryControl, switchGate, isWelcomeMode);

  const releaseLock = (): void => {
    currentRuntime?.releaseLock();
  };

  return {
    app,
    services,
    registry,
    switchLibrary,
    mountDemoLibrary,
    hasActiveRuntime,
    releaseLock,
  };
}

export type AppType = ReturnType<typeof buildHonoApp>;
