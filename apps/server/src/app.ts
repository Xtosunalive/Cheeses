import fs from "node:fs";
import {
  CheesesError,
  type ErrorDetail,
  LOCAL_OWNER_AUTH_CONTEXT,
  createErrorEnvelope,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ZodError } from "zod";
import { CommandService } from "./core/command.js";
import type { ReadModelStore } from "./core/read-model.js";
import { SqliteFtsReadModelStore } from "./core/sqlite-store.js";
// Composition root ONLY consumes domains through their index.ts facades
// (ARCHITECTURE §3.2: every domain exposes its public surface via the barrel alone).
import { type DiscovererPort, RemarkWikilinkDiscoverer } from "./domains/discovery/index.js";
import { DocumentService } from "./domains/documents/index.js";
import { OntologyService } from "./domains/ontology/index.js";
import { SearchService } from "./domains/search/index.js";
import { SystemService } from "./domains/system/index.js";
import { createConceptRoutes } from "./routes/concepts.js";
import { createDocumentRoutes } from "./routes/documents.js";
import { createGraphRoutes } from "./routes/graph.js";
import type { AppEnv } from "./routes/helpers.js";
import { createRelationRoutes } from "./routes/relations.js";
import { createSearchRoutes } from "./routes/search.js";
import { createSystemRoutes } from "./routes/system.js";

export interface CreateAppOptions {
  readonly libraryRealDir: string;
  readonly store?: ReadModelStore;
  readonly discoverer?: DiscovererPort;
}

export interface ServerServices {
  readonly store: ReadModelStore;
  readonly command: CommandService;
  readonly discoverer: DiscovererPort;
  readonly documents: DocumentService;
  readonly ontology: OntologyService;
  readonly system: SystemService;
  readonly search: SearchService;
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

  // 1.0 AuthContext seam: inject LocalOwner in 0.1 without mutating domain signatures
  base.use("*", async (c, next) => {
    c.set("auth", LOCAL_OWNER_AUTH_CONTEXT);
    await next();
  });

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
    return c.json(
      createErrorEnvelope("NOT_FOUND", `未找到接口路由：${c.req.method} ${c.req.path}`),
      404,
    );
  });

  // Mount all domain route slices at "/" (each route uses API_PATHS.* directly — zero double "/api/api/")
  const app = base
    .route("/", createSystemRoutes(services.system, services.documents))
    .route("/", createDocumentRoutes(services.documents))
    .route("/", createConceptRoutes(services.ontology, services.search))
    .route("/", createRelationRoutes(services.ontology))
    .route("/", createGraphRoutes(services.ontology))
    .route("/", createSearchRoutes(services.search));

  return app;
}

export function createApp(options: CreateAppOptions) {
  const libraryRealDir = fs.realpathSync(options.libraryRealDir);
  const store = options.store ?? new SqliteFtsReadModelStore(libraryRealDir);
  const command = new CommandService(libraryRealDir, store);
  const discoverer = options.discoverer ?? new RemarkWikilinkDiscoverer();
  const documents = new DocumentService(libraryRealDir, store, command, discoverer);
  const ontology = new OntologyService(store, command);
  const system = new SystemService(store, command, documents);
  const search = new SearchService(store);

  const services: ServerServices = {
    store,
    command,
    discoverer,
    documents,
    ontology,
    system,
    search,
  };

  const app = buildHonoApp(services);

  return { app, services };
}

export type AppType = ReturnType<typeof buildHonoApp>;
