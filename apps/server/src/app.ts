import fs from "node:fs";
import { CheesesError, type ErrorDetail, createErrorEnvelope } from "@cheeses/shared";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ZodError } from "zod";
import { CommandService } from "./core/command.js";
import { LocalSecurityManager } from "./core/local-security.js";
import type { ReadModelStore } from "./core/read-model.js";
import { SqliteFtsReadModelStore } from "./core/sqlite-store.js";
// Composition root ONLY consumes domains through their index.ts facades
// (ARCHITECTURE §3.2: every domain exposes its public surface via the barrel alone).
import { AiService, DiscoveryPipeline, WikiDrafter } from "./domains/ai/index.js";
import { type DiscovererPort, RemarkWikilinkDiscoverer } from "./domains/discovery/index.js";
import { DocumentService, LibraryWatcher } from "./domains/documents/index.js";
import { McpService } from "./domains/mcp/index.js";
import {
  AccessPolicyService,
  DomainService,
  OntologyService,
  ProposalService,
  createOntologyProjectionEnricher,
} from "./domains/ontology/index.js";
import { SearchService } from "./domains/search/index.js";
import { SecuritySettingsService, SystemService } from "./domains/system/index.js";
import { createAiRoutes } from "./routes/ai.js";
import { createConceptRoutes } from "./routes/concepts.js";
import { createDocumentRoutes } from "./routes/documents.js";
import { createDomainRoutes } from "./routes/domains.js";
import { createGraphRoutes } from "./routes/graph.js";
import type { AppEnv } from "./routes/helpers.js";
import { createMcpRoutes } from "./routes/mcp.js";
import { enforceLocalOwnerWriteGate, injectLocalOwner } from "./routes/middleware/auth.js";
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
}

export interface ServerServices {
  readonly store: ReadModelStore;
  readonly command: CommandService;
  readonly discoverer: DiscovererPort;
  readonly documents: DocumentService;
  readonly ontology: OntologyService;
  readonly domains: DomainService;
  readonly accessPolicy: AccessPolicyService;
  readonly proposals: ProposalService;
  readonly system: SystemService;
  readonly security: SecuritySettingsService;
  readonly ai: AiService;
  readonly discoveryPipeline: DiscoveryPipeline;
  readonly wikiDrafter: WikiDrafter;
  readonly search: SearchService;
  readonly watcher: LibraryWatcher;
  readonly localSecurity: LocalSecurityManager;
  readonly mcp: McpService;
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

  // 1.0 网关门 / API 门（ADR-050）：Web 回环统一注入 LocalOwner；全部非 GET 写路由
  // 必过 LocalOwner 写门（403 ROLE_FORBIDDEN 严拒不降级）。M10 起 `POST /mcp` 数据门
  // 由 MCP 网关门（routes/mcp.ts）全权接管 Origin/Host + Bearer 双校验并注入
  // AIConsumer，本全局门对该路径跳过（见 routes/middleware/auth.ts）。
  base.use("*", injectLocalOwner);
  base.use("*", enforceLocalOwnerWriteGate);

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
    .route("/", createSystemRoutes(services.system, services.documents, services.security))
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
    .route("/", createDomainRoutes(services.domains))
    .route("/", createAiRoutes(services.ai, services.discoveryPipeline, services.wikiDrafter))
    .route("/", createConceptRoutes(services.ontology, services.search, services.proposals))
    .route("/", createRelationRoutes(services.ontology, services.proposals))
    .route("/", createGraphRoutes(services.ontology))
    .route("/", createSearchRoutes(services.search))
    .route("/", createMcpRoutes(services.mcp));

  return app;
}

export function createApp(options: CreateAppOptions) {
  const libraryRealDir = fs.realpathSync(options.libraryRealDir);
  const store = options.store ?? new SqliteFtsReadModelStore(libraryRealDir);
  const command = new CommandService(libraryRealDir, store);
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
  const documents = new DocumentService(libraryRealDir, store, command, discoverer);
  const ontology = new OntologyService(store, command);
  const domains = new DomainService(store, command);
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
  const mcp = new McpService({ store, libraryRealDir, localSecurity });

  const services: ServerServices = {
    store,
    command,
    discoverer,
    documents,
    ontology,
    domains,
    accessPolicy,
    proposals,
    system,
    security,
    ai,
    discoveryPipeline,
    wikiDrafter,
    search,
    watcher,
    localSecurity,
    mcp,
  };

  const app = buildHonoApp(services);

  return { app, services };
}

export type AppType = ReturnType<typeof buildHonoApp>;
