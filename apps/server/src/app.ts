import fs from "node:fs";
import {
  type AuthMode,
  CheesesError,
  type ErrorDetail,
  createErrorEnvelope,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ZodError } from "zod";
import { BootstrapOwnerManager } from "./boot/bootstrap-owner.js";
import { type ServerConfig, loadServerConfig } from "./boot/config.js";
import { AuditChainManager } from "./core/audit-chain.js";
import { AuthStack } from "./core/auth-stack.js";
import { recoverIncompleteRestoreIfNeeded } from "./core/backup-fs.js";
import { CollabSqliteEngine } from "./core/collab-sqlite-ops.js";
import { CommandService } from "./core/command.js";
import { LocalSecurityManager } from "./core/local-security.js";
import type { ReadModelStore } from "./core/read-model.js";
import { SqliteFtsReadModelStore } from "./core/sqlite-store.js";
// Composition root ONLY consumes domains through their index.ts facades
// (ARCHITECTURE §3.2: every domain exposes its public surface via the barrel alone).
import { AiService, DiscoveryPipeline, WikiDrafter } from "./domains/ai/index.js";
import { BackupService } from "./domains/backup/index.js";
import { type DiscovererPort, RemarkWikilinkDiscoverer } from "./domains/discovery/index.js";
import { DocumentService, LibraryWatcher } from "./domains/documents/index.js";
import {
  ActivityService,
  ChangeProposalService,
  TalosGovernanceGate,
  TriageQueueService,
} from "./domains/governance/index.js";
import { McpService } from "./domains/mcp/index.js";
import {
  AccessPolicyService,
  DomainService,
  OntologyService,
  ProposalService,
  createOntologyProjectionEnricher,
} from "./domains/ontology/index.js";
import { OrgService } from "./domains/org/index.js";
import { SearchService } from "./domains/search/index.js";
import {
  AuditChainService,
  ChangesCursorService,
  SecuritySettingsService,
  SystemService,
} from "./domains/system/index.js";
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
import { createMcpTokenRoutes } from "./routes/mcp-tokens.js";
import { createMcpRoutes } from "./routes/mcp.js";
import { createAuthMiddleware } from "./routes/middleware/auth.js";
import { createOrgRoutes } from "./routes/org.js";
import { createRelationRoutes } from "./routes/relations.js";
import { createSearchRoutes } from "./routes/search.js";
import { createSettingsRoutes } from "./routes/settings.js";
import { createSystemRoutes } from "./routes/system.js";

export interface CreateAppOptions {
  readonly libraryRealDir: string;
  readonly store?: ReadModelStore;
  readonly discoverer?: DiscovererPort;
  /** 初始实时监听偏好（来自 `.cheeses/local-mounts.yaml`，默认 true；start 由组合根在 boot 同步后调用）。 */
  readonly watcherEnabled?: boolean;
  readonly config?: ServerConfig;
  readonly authMode?: AuthMode;
  readonly collab?: CollabSqliteEngine;
  readonly bootstrapToken?: string;
}

export interface ServerServices {
  readonly config: ServerConfig;
  readonly collab: CollabSqliteEngine;
  readonly auditChain: AuditChainManager;
  readonly bootstrapOwner: BootstrapOwnerManager;
  readonly authStack: AuthStack;
  readonly store: ReadModelStore;
  readonly command: CommandService;
  readonly discoverer: DiscovererPort;
  readonly documents: DocumentService;
  readonly ontology: OntologyService;
  readonly domains: DomainService;
  readonly accessPolicy: AccessPolicyService;
  readonly proposals: ProposalService;
  readonly activity: ActivityService;
  readonly triageQueue: TriageQueueService;
  readonly governanceProposals: ChangeProposalService;
  readonly talosGate: TalosGovernanceGate;
  readonly system: SystemService;
  readonly changesCursor: ChangesCursorService;
  readonly security: SecuritySettingsService;
  readonly ai: AiService;
  readonly discoveryPipeline: DiscoveryPipeline;
  readonly wikiDrafter: WikiDrafter;
  readonly search: SearchService;
  readonly watcher: LibraryWatcher;
  readonly localSecurity: LocalSecurityManager;
  readonly mcp: McpService;
  readonly org: OrgService;
  readonly backup: BackupService;
  readonly auditChainService: AuditChainService;
}

function formatZodIssues(err: ZodError): ErrorDetail[] {
  return err.issues.map((issue) => {
    const field = issue.path.length > 0 ? issue.path.map(String).join(".") : undefined;
    const message =
      issue.code === "unrecognized_keys"
        ? `存在未允许的额外字段：${issue.keys.join(", ")}`
        : issue.message;
    return {
      ...(field ? { field } : {}),
      message,
    };
  });
}

function buildHonoApp(services: ServerServices) {
  const base = new Hono<AppEnv>();

  base.use("*", createAuthMiddleware(services.authStack));

  // Unified error handler returning canonical ApiErrorEnvelope
  base.onError((err, c) => {
    if (err instanceof CheesesError) {
      return c.json(err.toEnvelope(), err.status as ContentfulStatusCode);
    }

    if (err instanceof ZodError) {
      const details = formatZodIssues(err);
      const firstMessage = details[0]?.message ?? "请求参数校验失败。";
      return c.json(
        createErrorEnvelope("VALIDATION_ERROR", firstMessage, {
          details,
          remediation: "请检查请求参数字段与格式是否符合接口规范。",
        }),
        422,
      );
    }

    return c.json(
      createErrorEnvelope("INTERNAL_ERROR", "服务器内部错误，请稍后重试。", {
        remediation: "如问题持续，请检查服务端日志与知识库真身文件完整性。",
      }),
      500,
    );
  });

  base.notFound((c) => {
    // 反红线：不回显客户端可控的请求路径（仅描述性文案，状态码/错误码不变）。
    return c.json(
      createErrorEnvelope("NOT_FOUND", "未找到接口路由，请检查请求方法与路径是否正确。"),
      404,
    );
  });

  // Mount all domain route slices at "/" (each route uses API_PATHS.* directly — zero double "/api/api/")
  const app = base
    .route(
      "/",
      createSystemRoutes(
        services.system,
        services.documents,
        services.security,
        services.changesCursor,
      ),
    )
    .route("/", createDocumentRoutes(services.documents))
    .route(
      "/",
      createSettingsRoutes(
        services.ontology,
        services.documents,
        services.watcher,
        services.proposals,
        services.accessPolicy,
      ),
    )
    .route("/", createDomainRoutes(services.domains, services.documents))
    .route(
      "/",
      createAiRoutes(
        services.ai,
        services.discoveryPipeline,
        services.wikiDrafter,
        services.talosGate,
      ),
    )
    .route(
      "/",
      createConceptRoutes(
        services.ontology,
        services.search,
        services.proposals,
        services.activity,
        services.talosGate,
      ),
    )
    .route("/", createRelationRoutes(services.ontology, services.proposals, services.talosGate))
    .route("/", createGovernanceRoutes(services.triageQueue, services.governanceProposals))
    .route("/", createGraphRoutes(services.ontology))
    .route("/", createSearchRoutes(services.search))
    .route("/", createMcpRoutes(services.mcp, services.config))
    .route(
      "/",
      createMcpTokenRoutes({
        collab: services.collab,
        auditChain: services.auditChain,
        localSecurity: services.localSecurity,
        mcp: services.mcp,
        domains: services.domains,
      }),
    )
    .route("/", createAuthRoutes(services.authStack, services.collab, services.auditChain))
    .route("/", createOrgRoutes(services.org))
    .route("/", createBackupRoutes(services.backup))
    .route("/", createAuditRoutes(services.auditChainService));

  return app;
}

export function createApp(options: CreateAppOptions) {
  const libraryRealDir = fs.realpathSync(options.libraryRealDir);
  recoverIncompleteRestoreIfNeeded(libraryRealDir);
  const config =
    options.config ??
    loadServerConfig({
      CHEESES_LIBRARY_DIR: libraryRealDir,
      CHEESES_AUTH_MODE: options.authMode ?? "disabled_local_only",
      CHEESES_TRUSTED_HOSTS: process.env.CHEESES_TRUSTED_HOSTS,
      CHEESES_TRUSTED_ORIGINS: process.env.CHEESES_TRUSTED_ORIGINS,
    });
  const collab = options.collab ?? CollabSqliteEngine.open(libraryRealDir);
  const auditChain = new AuditChainManager(libraryRealDir, collab);
  auditChain.reconcileOnBoot();
  const bootstrapOwner = new BootstrapOwnerManager(
    options.bootstrapToken ?? process.env.CHEESES_BOOTSTRAP_TOKEN,
  );
  const store =
    options.store ??
    new SqliteFtsReadModelStore(libraryRealDir, {
      getDefaultOwnerUserId: () => collab.getPrimaryOwnerUserId(),
    });
  const authStack = new AuthStack({
    config,
    collab,
    bootstrapOwner,
    getStewardDomainIds: (userId) =>
      store
        .getOntology()
        .domains.filter((d) => (d.steward_user_ids ?? []).includes(userId))
        .map((d) => d.id),
  });
  const command = new CommandService(libraryRealDir, store, collab, auditChain);
  const localSecurity = new LocalSecurityManager(libraryRealDir);
  const ai = new AiService(store, localSecurity);
  // 1.0 逻辑知识域 + v1.3 策略门禁列投影 enricher（ADR-049 / ADR-056 / ADR-073 依赖倒置缝）：
  // 闭包现读最新本体、生效态访问策略与本机安全配置，补齐 resolved_domain_ids /
  // ai_batch_allowed / mcp_accessible / source_tags / pii_tagged 计算态；搜索片段脱敏回调同步注入。
  store.setProjectionEnricher(
    createOntologyProjectionEnricher(store, (text) => ai.piiGuard.inspectForTagging(text)),
  );
  store.setSnippetSanitizer?.((text) => ai.piiGuard.maskForDisplay(text));
  const discoverer = options.discoverer ?? new RemarkWikilinkDiscoverer();
  const documents = new DocumentService(
    libraryRealDir,
    store,
    command,
    discoverer,
    collab,
    auditChain,
  );
  const ontology = new OntologyService(store, command, collab);
  const domains = new DomainService(store, command, collab);
  // v1.3 独立访问策略（ADR-073）：GET 生效态 + PATCH VAL-07 原子升级写盘与派生门禁列重算
  const accessPolicy = new AccessPolicyService(store, command);
  // M9 两阶段发现与综述起草（ADR-052：读侧编排零真身写权；LLM 调用绝不占用 Command 串行队列）
  const discoveryPipeline = new DiscoveryPipeline({
    store,
    piiGuard: ai.piiGuard,
    security: localSecurity,
  });
  discoveryPipeline.setAuditRetentionResolver(() => localSecurity.getAuditRetentionDays());
  const wikiDrafter = new WikiDrafter({
    store,
    piiGuard: ai.piiGuard,
    security: localSecurity,
  });
  wikiDrafter.setAuditRetentionResolver(() => localSecurity.getAuditRetentionDays());
  const proposals = new ProposalService(store, command);
  const activity = new ActivityService(store, collab);
  const triageQueue = new TriageQueueService(store, collab);
  const governanceProposals = new ChangeProposalService(store, command, collab, auditChain);
  const talosGate = new TalosGovernanceGate(store, governanceProposals);
  const changesCursor = new ChangesCursorService(collab);
  const watcher = new LibraryWatcher({
    libraryRealDir,
    command,
    getIgnorePaths: () => store.getOntology().ignore_paths,
    runSync: (trigger) => documents.runSyncedScan(trigger),
    enabled: options.watcherEnabled ?? true,
  });
  documents.setWatcherControl(watcher);
  const system = new SystemService(
    store,
    command,
    documents,
    () => watcher.isEnabled(),
    () => localSecurity.getAuditRetentionDays(),
  );
  const security = new SecuritySettingsService(localSecurity, store);
  if (store instanceof SqliteFtsReadModelStore) {
    store.setSelfHealHandler(async () => {
      await system.runSyncedRebuild();
    });
  }
  const search = new SearchService(store);
  // M10 本机 MCP（ADR-053）：只读工具层 + 双传输门面（POST /mcp 数据门 + stdio 独立入口）。
  const mcp = new McpService({ store, libraryRealDir, localSecurity, collab, auditChain });
  const org = new OrgService({
    collab,
    auditChain,
    localSecurity,
    onUsersDisabled: async (disabledUserIds) => {
      if (disabledUserIds.length === 0) return;
      const disabledSet = new Set(disabledUserIds);
      const ontologyFile = store.getOntology();
      const hasDangling = ontologyFile.domains.some((d) =>
        (d.steward_user_ids ?? []).some((id) => disabledSet.has(id)),
      );
      if (!hasDangling) return;
      await command.runExclusive(async () => {
        const latest = store.getOntology();
        const nextDomains = latest.domains.map((d) => ({
          ...d,
          steward_user_ids: (d.steward_user_ids ?? []).filter((id) => !disabledSet.has(id)),
        }));
        await command.persistOntologyUnlocked({ ...latest, domains: nextDomains });
      });
    },
  });
  const backup = new BackupService({ libraryRealDir, command, collab, store });
  const auditChainService = new AuditChainService(auditChain);

  const services: ServerServices = {
    config,
    collab,
    auditChain,
    bootstrapOwner,
    authStack,
    store,
    command,
    discoverer,
    documents,
    ontology,
    domains,
    accessPolicy,
    proposals,
    activity,
    triageQueue,
    governanceProposals,
    talosGate,
    system,
    changesCursor,
    security,
    ai,
    discoveryPipeline,
    wikiDrafter,
    search,
    watcher,
    localSecurity,
    mcp,
    org,
    backup,
    auditChainService,
  };

  const app = buildHonoApp(services);

  return { app, services };
}

export type AppType = ReturnType<typeof buildHonoApp>;
