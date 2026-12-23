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
  type SwitchLibraryResponse,
  createErrorEnvelope,
  isLibraryScopedWriteRequest,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ZodError } from "zod";
import type { ServerConfig } from "./boot/config.js";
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
import { appendSyncLogToClosedLibrary } from "./core/closed-library-sync-log.js";
import type { CollabSqliteEngine } from "./core/collab-sqlite-ops.js";
import { LibraryRegistry } from "./core/library-registry.js";
import type { ReadModelStore } from "./core/read-model.js";
import type { DiscovererPort } from "./domains/discovery/index.js";
import { LibraryControlService } from "./domains/system/index.js";
import { createAiRoutes } from "./routes/ai.js";
import { createAssistRoutes } from "./routes/assist.js";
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
import { createMcpTokenRoutes } from "./routes/mcp-tokens.js";
import { createMcpRoutes } from "./routes/mcp.js";
import { createAuthMiddleware } from "./routes/middleware/auth.js";
import { createOntologyRoutes } from "./routes/ontology.js";
import { createOrgRoutes } from "./routes/org.js";
import { createPassagesRoutes } from "./routes/passages.js";
import { createRelationRoutes } from "./routes/relations.js";
import { createSearchRoutes } from "./routes/search.js";
import { createSettingsRoutes } from "./routes/settings.js";
import { createSystemRoutes } from "./routes/system.js";

export type { ServerServices } from "./boot/library-runtime.js";

export interface CreateAppOptions {
  readonly libraryRealDir: string;
  readonly registryPath?: string;
  readonly store?: ReadModelStore;
  readonly discoverer?: DiscovererPort;
  /** 初始实时监听偏好（来自 `.cheeses/local-mounts.yaml`，默认 true；start 由组合根在 boot 同步后调用）。 */
  readonly watcherEnabled?: boolean;
  readonly config?: ServerConfig;
  readonly authMode?: AuthMode;
  readonly collab?: CollabSqliteEngine;
  readonly bootstrapToken?: string;
}

function buildHonoApp(
  services: ServerServices,
  libraryControl: LibraryControlService,
  switchGate: LibrarySwitchGate,
) {
  const s = services;
  const base = new Hono<AppEnv>();

  base.use("*", createRequestContextMiddleware());
  base.use("*", createAuthMiddleware(services.authStack));
  base.use("*", async (c, next) => {
    const activeLibraryId = libraryControl.list().active_library_id;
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
    const latestActiveId = libraryControl.list().active_library_id;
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
    .route("/", createDocumentRoutes(s.documents, s.documentReferences, s.evidencePack))
    .route(
      "/",
      createSettingsRoutes(
        s.ontology,
        s.documents,
        s.watcher,
        s.proposals,
        s.accessPolicy,
        s.evidenceConsent,
        s.evidenceOrganizeRunner,
      ),
    )
    .route("/", createDomainRoutes(s.domains, s.documents))
    .route("/", createOntologyRoutes(s.conceptTypes, s.aliasGlossary))
    .route(
      "/",
      createAiRoutes(s.ai, s.discoveryPipeline, s.wikiDrafter, s.talosGate, s.discoveryJobRunner),
    )
    .route("/", createConceptRoutes(s.ontology, s.search, s.proposals, s.activity, s.talosGate))
    .route("/", createRelationRoutes(s.ontology, s.proposals, s.talosGate))
    .route("/", createGovernanceRoutes(s.triageQueue, s.governanceProposals))
    .route("/", createAssistRoutes(s.assist, s.assistAdoption))
    .route("/", createGraphRoutes(s.ontology))
    .route("/", createSearchRoutes(s.search))
    .route("/", createMcpRoutes(s.mcp, s.config))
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
    .route("/", createPassagesRoutes(s.passageRetrieval, s.passageFollowups, s.passageIssues));

  return app;
}

export function createApp(options: CreateAppOptions) {
  const libraryRealDir = fs.realpathSync(options.libraryRealDir);
  const resolvedRegistryPath =
    options.registryPath?.trim() ||
    process.env.CHEESES_LIBRARY_REGISTRY_PATH?.trim() ||
    path.join(os.tmpdir(), `cheeses-test-registry-${crypto.randomUUID()}.json`);
  const registry = new LibraryRegistry(resolvedRegistryPath);
  registry.ensureRegisteredAndActive(libraryRealDir);

  const getLibraryId = () => registry.getState().active_library_id ?? "default";
  // ADR-119：初始运行态绑定注册时的目标库 ID（求值一次），历史证据写入不读全局活动 ID。
  const boundLibraryId = registry.getState().active_library_id ?? "default";
  let currentRuntime: LibraryRuntime = createLibraryRuntime(libraryRealDir, {
    ...options,
    getLibraryId,
    libraryId: boundLibraryId,
  });
  const services = createSwappableServices(() => currentRuntime.services);

  let switchChain: Promise<unknown> = Promise.resolve();
  const switchGate = createLibrarySwitchGate();

  const closeRuntimeSafe = async (runtime: LibraryRuntime): Promise<void> => {
    // fix4：运行态关闭推进该库单次失效计数（原运行态在途单次任务按计数丢弃）。
    runtime.services.localSecurity.bumpEvidenceInvalidation();
    // 先置运行态关闭标记并注入延迟日志通道（ADR-119）：挂起的同步/回调释放后，错误流水
    // 仍写**原库** sync_logs——当前活动库即原库时用当前新 store，否则经 core 对原库现有
    // index.sqlite 极小写入；绝不写另一库、绝不重开采集运行态、绝不创建文件。
    runtime.services.documents.markRuntimeClosed((entry) => {
      const state = registry.getState();
      const activeRoot = state.libraries.find(
        (lib) => lib.id === state.active_library_id,
      )?.root_path;
      let activeIsSame = false;
      try {
        activeIsSame =
          activeRoot != null &&
          fs.realpathSync(activeRoot) === fs.realpathSync(runtime.libraryRealDir);
      } catch {
        activeIsSame = false;
      }
      if (activeIsSame) {
        try {
          services.store.appendSyncLog(entry);
          return;
        } catch {
          // 当前 store 不可用时落到原库文件极小写入
        }
      }
      appendSyncLogToClosedLibrary(runtime.libraryRealDir, entry);
    });
    try {
      await runtime.services.watcher.close();
    } catch {
      // ignore cleanup error
    }
    try {
      if ("close" in runtime.services.store && typeof runtime.services.store.close === "function") {
        runtime.services.store.close();
      }
    } catch {
      // ignore cleanup error
    }
    try {
      runtime.services.documentLinkIndex.clear();
    } catch {
      // ignore cleanup error
    }
    try {
      runtime.services.collab.close();
    } catch {
      // ignore cleanup error
    }
  };

  const performSwitch = async (targetId: string): Promise<SwitchLibraryResponse> =>
    switchGate.runSwitch(async (waitForWritesIdle) => {
      const target = registry.validateTargetForSwitch(targetId);
      if (targetId === registry.getState().active_library_id) {
        const updated = registry.markActive(targetId);
        return { active_library_id: targetId, library: updated };
      }

      currentRuntime.services.discoveryJobRunner.assertNoActiveJob();
      currentRuntime.services.discoveryPipeline.assertNoSyncRun();

      await waitForWritesIdle();
      await currentRuntime.services.command.runExclusive(async () => {});

      // 排空在途写请求后复查：防止等待期间有请求刚启动发现作业或同步发现（P1）
      currentRuntime.services.discoveryJobRunner.assertNoActiveJob();
      currentRuntime.services.discoveryPipeline.assertNoSyncRun();

      const prevConfig = currentRuntime.services.config;
      const nextConfig: ServerConfig = {
        ...prevConfig,
        libraryDir: target.root_path,
        libraryRealDir: target.root_path,
        libraryName: path.basename(target.root_path) || target.root_path,
        sessionSecret: "",
      };
      const nextWatcherEnabled =
        options.watcherEnabled === false ? false : loadLocalMounts(target.root_path).watcherEnabled;

      // 先就绪新库运行时再关旧库并原子切换引用；若新库打开/初始化失败，清理半成品并保持旧库完好（失败零副作用）
      const nextRuntime = createLibraryRuntime(target.root_path, {
        config: nextConfig,
        watcherEnabled: nextWatcherEnabled,
        discoverer: options.discoverer,
        bootstrapToken: options.bootstrapToken,
        getLibraryId,
        // ADR-119：显式绑定切换目标 ID——切换期间/之后旧运行态晚到写入按各自绑定 ID 落库或拒绝。
        libraryId: targetId,
      });
      // v3.7 W3（ADR-122）：切库即前移目标库运行态代次并持久化——必须在 initializeOnBoot
      // / 启动清扫 / watcher 启动（可能触发切入扫描→自动整理排队）**之前**完成，
      // 杜绝「切回后旧许可先送模一次、随后才失效」的过晚时机（fix3 switchBack 负例）。
      // A→B→A 回到原库同样前移；初始启动不前移，重启保持持续许可。
      try {
        nextRuntime.services.localSecurity.bumpEvidenceConsentEpoch();
      } catch (err) {
        // fix4：代次前移失败不阻断切库，但**禁止该库继续自动发送**——推进失效计数并
        // 保留错误于 sync_logs 通道之外（单次/持续任务均按计数/代次拦截）。
        nextRuntime.services.localSecurity.bumpEvidenceInvalidation();
        nextRuntime.services.documents.markRuntimeClosed(() => undefined);
        void err;
      }
      // fix4：切库本身推进单次失效计数（A→B→A、modelABA、egressABA 防线之一）。
      nextRuntime.services.localSecurity.bumpEvidenceInvalidation();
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
      } catch (err) {
        await closeRuntimeSafe(nextRuntime);
        throw err;
      }

      let activeEntry: LibraryEntry;
      try {
        activeEntry = registry.markActive(targetId);
      } catch (err) {
        await closeRuntimeSafe(nextRuntime);
        throw err;
      }

      const prevRuntime = currentRuntime;
      currentRuntime = nextRuntime;
      await closeRuntimeSafe(prevRuntime);
      return { active_library_id: targetId, library: activeEntry };
    });

  const switchLibrary = (targetId: string): Promise<SwitchLibraryResponse> => {
    const run = switchChain.then(() => performSwitch(targetId));
    switchChain = run.catch(() => undefined);
    return run;
  };

  const libraryControl = new LibraryControlService(registry, switchLibrary);
  const app = buildHonoApp(services, libraryControl, switchGate);

  return { app, services, registry, switchLibrary };
}

export type AppType = ReturnType<typeof buildHonoApp>;
