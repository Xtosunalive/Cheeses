import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import {
  type AiConsumerAuthContext,
  type CheckAnswerableResponse,
  MCP_TOOL_NAMES,
  type McpConnectionInfoResponse,
  type McpHttpConfig,
  type McpPreviewMemoryRequest,
  type McpPreviewQueryRequest,
  type McpPreviewQueryResponse,
  type McpSearchMemoryOutput,
  type McpStdioConfig,
  type McpToolName,
} from "@cheeses/shared";
import type { AuditChainManager } from "../../core/audit-chain.js";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { LocalSecurityManager } from "../../core/local-security.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { PassageRetrievalService } from "../passages/index.js";
import type { SummaryProjectionService } from "../summary/index.js";
import { McpAnswerabilityService } from "./answerability.js";
import type { McpProvider } from "./gate-shared.js";
import { McpAuditWriter } from "./gate-shared.js";
import { McpMemoryGate } from "./memory-gate.js";
import { McpPassageGate } from "./passage-gate.js";
import { McpReadGate } from "./read-gate.js";
import { McpTokenRegistry } from "./token-registry.js";

export { McpTokenRegistry };
import { createMcpToolServer } from "./tool-registry.js";
import { connectMcpStdio, createMcpHttpHandler } from "./transport.js";

/**
 * MCP 域门面（M10 / ADR-053 / 契约 07 §2.2-§2.3；v2.0 M18 ADR-094）：组合根只经本门面
 * 消费 MCP 能力。
 * - 只读工具层：10 工具白名单（`MCP_TOOL_NAMES`），读侧单点门禁先滤再计数；服务级
 *   `instructions` 与工具入参字段说明见 tool-registry（HTTP 网关与 stdio 共用）；
 * - 双传输：`handleHttpRequest`（POST /mcp 无状态 Streamable HTTP）与 `connectStdio`
 *   （独立只读入口）共用同一工具层，审计 provider 分别记 `mcp_http` / `mcp_stdio`；
 * - **M18 多令牌**：`attachTokenRegistry` 注入多命名 Bearer 注册表（由
 *   routes/mcp-tokens 组合缝或 stdio 入口装配），网关认证经
 *   `resolveAiConsumerIdentity`（HTTP 不回落旧令牌），命中令牌按
 *   `全局开放域 ∩ 令牌域` 构建请求级 scoped 读门（A 令牌看不到 B 域）；
 * - 管理/试测端点数据源：`getConnectionInfo`（复制即可用配置，内嵌真实令牌——运行时
 *   API 载荷，严禁落真身文件与日志）、`rotateToken`（旧令牌立即失效）、
 *   `checkAnswerableForWeb`（与 MCP 工具共用同一确定性三态函数）、
 *   `buildTokenConnectionConfigs`（按新签发令牌定制的复制即可用双传输配置）。
 */

export interface McpServiceDeps {
  readonly store: ReadModelStore;
  /** 库根 realpath（stdio 配置 CHEESES_LIBRARY_DIR 载荷）。 */
  readonly libraryRealDir: string;
  readonly localSecurity: LocalSecurityManager;
  /** 可选协作库与哈希审计链（HTTP 管理写 rotateToken 入链用；stdio 只读可省略）。 */
  readonly collab?: CollabSqliteEngine;
  readonly auditChain?: AuditChainManager;
  /** 可选读前保鲜/令牌复核钩子（stdio 长连接保鲜与撤权用）。 */
  readonly beforeRead?: () => void;
  /** 可选原段检索与分层摘要服务（v3.8 W4 原段直达 MCP 工具与暴露试查用）。 */
  readonly passageRetrieval?: PassageRetrievalService;
  readonly summaryProjection?: SummaryProjectionService;
}

export class McpService {
  private readonly gate: McpReadGate;
  private readonly passageGate: McpPassageGate;
  private readonly memoryGate: McpMemoryGate;
  private readonly answerability: McpAnswerabilityService;
  private readonly auditWriter: McpAuditWriter;
  private readonly deps: McpServiceDeps;
  private tokenRegistry: McpTokenRegistry | null = null;
  private passageRetrieval?: PassageRetrievalService;
  private summaryProjection?: SummaryProjectionService;

  constructor(deps: McpServiceDeps) {
    this.deps = deps;
    this.passageRetrieval = deps.passageRetrieval;
    this.summaryProjection = deps.summaryProjection;
    const resolveRetentionDays = () => deps.localSecurity.getAuditRetentionDays();
    this.auditWriter = new McpAuditWriter(deps.store, resolveRetentionDays);
    this.gate = new McpReadGate({
      store: deps.store,
      resolveRetentionDays,
      beforeRead: deps.beforeRead,
    });
    this.passageGate = new McpPassageGate({
      store: deps.store,
      auditWriter: this.auditWriter,
      beforeRead: deps.beforeRead,
      getPassageRetrieval: () => this.passageRetrieval,
      getSummaryProjection: () => this.summaryProjection,
    });
    this.memoryGate = new McpMemoryGate({
      store: deps.store,
      readGate: this.gate,
      passageGate: this.passageGate,
      auditWriter: this.auditWriter,
    });
    this.answerability = new McpAnswerabilityService({
      gate: this.gate,
      auditWriter: this.auditWriter,
    });
  }

  /** 注入原段检索与分层摘要服务（组合根装配完成后调用，供 2 个原段工具与试查共用）。 */
  attachPassageServices(services: {
    readonly passageRetrieval?: PassageRetrievalService;
    readonly summaryProjection?: SummaryProjectionService;
  }): void {
    if (services.passageRetrieval !== undefined) {
      this.passageRetrieval = services.passageRetrieval;
    }
    if (services.summaryProjection !== undefined) {
      this.summaryProjection = services.summaryProjection;
    }
  }

  /**
   * M18 组合缝：注入多命名 Bearer 注册表（routes/mcp-tokens 工厂或 stdio 入口在启动期
   * 调用一次）。未注入时 HTTP 网关认证一律 401（fail-closed，绝不静默回落旧令牌）。
   */
  attachTokenRegistry(registry: McpTokenRegistry): void {
    this.tokenRegistry = registry;
  }

  // --- 数据门（POST /mcp 网关门放行后进入 SDK transport） ---

  /** Bearer → 多令牌注册表认证（HTTP 不回落旧令牌；注册表未装配恒 null）。 */
  resolveAiConsumerIdentity(bearer: string): AiConsumerAuthContext | null {
    return this.tokenRegistry?.authenticateHttpBearer(bearer) ?? null;
  }

  handleHttpRequest(
    incoming: IncomingMessage,
    outgoing: ServerResponse,
    auth?: AiConsumerAuthContext,
  ): Promise<void> {
    return createMcpHttpHandler(this.toolContext("mcp_http", auth))(incoming, outgoing);
  }

  /** stdio 独立只读入口（阻塞至客户端断开；命名令牌会话按令牌域构建 scoped 读门）。 */
  connectStdio(auth?: AiConsumerAuthContext): Promise<void> {
    return connectMcpStdio(this.toolContext("mcp_stdio", auth));
  }

  /** 构建装载 10 只读工具的 MCP 服务端实例（stdio 会话/镜像单测共用同一工具层）。 */
  buildToolServer(provider: McpProvider, auth?: AiConsumerAuthContext) {
    return createMcpToolServer(this.toolContext(provider, auth));
  }

  /**
   * 工具上下文（M18）：`auth === undefined`（legacy 本机令牌 / 设置页试测）复用共享无约束门；
   * 命名令牌传入 `auth` 后严格按 `全局开放域 ∩ auth.scoped_domain_ids` 构建请求级 scoped 读门
   * （fail-closed：即使 `scoped_domain_ids` 为空数组 `[]` 也恒过滤为 0 域可见）。
   */
  private toolContext(provider: McpProvider, auth?: AiConsumerAuthContext) {
    if (!auth) {
      // stdio 与 HTTP MCP 传输统一绑定 AIConsumer 只读身份（ADR-050/053）。
      return {
        gate: this.gate,
        passageGate: this.passageGate,
        memoryGate: this.memoryGate,
        answerability: this.answerability,
        identity: { provider, actor: "AIConsumer" as const, token_id: "default" },
      };
    }
    const resolveRetentionDays = () => this.deps.localSecurity.getAuditRetentionDays();
    const gate = new McpReadGate({
      store: this.deps.store,
      resolveRetentionDays,
      tokenScopedDomainIds: auth.scoped_domain_ids,
      beforeRead: this.deps.beforeRead,
    });
    const memoryGate = new McpMemoryGate({
      store: this.deps.store,
      readGate: gate,
      passageGate: this.passageGate,
      auditWriter: this.auditWriter,
    });
    return {
      gate,
      passageGate: this.passageGate,
      memoryGate,
      answerability: new McpAnswerabilityService({ gate, auditWriter: this.auditWriter }),
      identity: { provider, actor: "AIConsumer" as const, token_id: auth.token_id },
    };
  }

  // --- 管理 / 试测端点数据源（仅 LocalOwner 回环，契约 07 §2.2） ---

  getConnectionInfo(): McpConnectionInfoResponse {
    const token = this.deps.localSecurity.getSecurityFile().mcp_bearer_token;
    return {
      token_masked: this.deps.localSecurity.maskToken(),
      stdio_config: {
        type: "stdio",
        command: process.execPath,
        args: [resolveTxCliEntry(), resolveStdioEntryPath()],
        env: {
          CHEESES_LIBRARY_DIR: this.deps.libraryRealDir,
          CHEESES_MCP_BEARER_TOKEN: token,
        },
      },
      http_config: {
        type: "streamable_http",
        url: `http://127.0.0.1:${resolveMcpHttpPort()}${MCP_HTTP_ENDPOINT_PATH}`,
        headers: { Authorization: `Bearer ${token}` },
      },
      authorized_domains_count: this.gate.countAuthorizedDomains(),
      authorized_concepts_count: this.gate.countAuthorizedConcepts(),
      tools: [...MCP_TOOL_NAMES] satisfies McpToolName[],
    };
  }

  /** 重置本机随机 Bearer 令牌并入哈希审计链（旧令牌立即失效，零明文/哈希入链）。 */
  rotateToken(actor?: {
    readonly userId: string;
    readonly role: string;
  }): McpConnectionInfoResponse {
    this.deps.localSecurity.rotateToken();
    if (this.deps.collab && this.deps.auditChain) {
      const now = new Date().toISOString();
      let auditHead: { seq: number; entryHash: string } | null = null;
      const tx = this.deps.collab.db.transaction(() => {
        auditHead = this.deps.auditChain!.appendEntryInCurrentTx({
          actorUserId: actor?.userId ?? "system",
          actorRole: actor?.role ?? "owner",
          actionId: "mcp.token_rotate",
          riskTier: "L3",
          targetRef: "local-mcp-token",
          outcome: "ok",
          detailSummary: "rotated local mcp bearer token",
          createdAt: now,
        });
      });
      tx();
      if (auditHead) {
        const head = auditHead as { seq: number; entryHash: string };
        this.deps.auditChain.flushExternalAnchor(head.seq, head.entryHash);
      }
    }
    return this.getConnectionInfo();
  }

  /**
   * M18（R19 / AC-R19-01）：按新签发命名令牌定制的「复制即可用」双传输配置——复用
   * getConnectionInfo 组装逻辑按该令牌定制（内嵌本次一次性明文令牌）。明文仅存在于
   * 返回的运行时 API 载荷，严禁落真身文件/日志/审计。
   */
  buildTokenConnectionConfigs(tokenPlaintext: string): {
    readonly stdio_config: McpStdioConfig;
    readonly http_config: McpHttpConfig;
  } {
    const stdioEntry = resolveStdioEntryPath();
    const args = stdioEntry.endsWith(".ts") ? [resolveTxCliEntry(), stdioEntry] : [stdioEntry];
    return {
      stdio_config: {
        type: "stdio",
        command: process.execPath,
        args,
        env: {
          CHEESES_LIBRARY_DIR: this.deps.libraryRealDir,
          CHEESES_MCP_BEARER_TOKEN: tokenPlaintext,
        },
      },
      http_config: {
        type: "streamable_http",
        url: `http://127.0.0.1:${resolveMcpHttpPort()}${MCP_HTTP_ENDPOINT_PATH}`,
        headers: { Authorization: `Bearer ${tokenPlaintext}` },
      },
    };
  }

  /** 设置页单行试测框入口（LocalOwner 身份；与 MCP 工具共用同一确定性函数）。 */
  checkAnswerableForWeb(question: string): Promise<CheckAnswerableResponse> {
    return this.answerability.checkAnswerable(
      { provider: "mcp_http", actor: "LocalOwner" },
      question,
    );
  }

  /** 目录原段暴露试查入口（与 `search_passages` 共用同一门禁实现）。 */
  previewPassageQuery(input: McpPreviewQueryRequest): Promise<McpPreviewQueryResponse> {
    return this.passageGate.previewPassages(input);
  }

  /** 综合记忆试查入口（Owner 预览；`scoped_domain_ids` 缺省沿用全局授权，`[]` 仅预览开放目录原段）。 */
  previewMemoryQuery(input: McpPreviewMemoryRequest): Promise<McpSearchMemoryOutput> {
    const identity = {
      provider: "mcp_http",
      actor: "LocalOwner",
      token_id: "web-preview",
    } as const;
    const queryInput = { query: input.query, limit: input.limit };
    if (input.scoped_domain_ids === undefined) {
      return this.memoryGate.searchMemory(identity, queryInput);
    }
    const scopedGate = new McpReadGate({
      store: this.deps.store,
      resolveRetentionDays: () => this.deps.localSecurity.getAuditRetentionDays(),
      tokenScopedDomainIds: input.scoped_domain_ids,
      beforeRead: this.deps.beforeRead,
    });
    const scopedMemoryGate = new McpMemoryGate({
      store: this.deps.store,
      readGate: scopedGate,
      passageGate: this.passageGate,
      auditWriter: this.auditWriter,
    });
    return scopedMemoryGate.searchMemory(identity, queryInput);
  }

  // --- 网关门辅助（routes/mcp.ts 薄路由消费，防存在性/令牌语义泄漏进路由） ---

  /**
   * 校验 Bearer 明文令牌与 `.cheeses/local-security.json` 现值一致（重置后旧值立即
   * false）。常数时间比较（P2 加固）：`timingSafeEqual` 要求等长，长度不等先短路
   * （合法令牌恒为 64 位 hex，长度本身不构成可利用信息）；回环威胁模型下的廉价加固。
   */
  isBearerTokenValid(token: string): boolean {
    if (token.length === 0) {
      return false;
    }
    const expected = this.deps.localSecurity.getSecurityFile().mcp_bearer_token;
    const provided = Buffer.from(token, "utf8");
    const reference = Buffer.from(expected, "utf8");
    if (provided.length !== reference.length) {
      return false;
    }
    return crypto.timingSafeEqual(provided, reference);
  }

  /** 网关门 403/401 拦截审计（EC-15：非法 Origin/Host 与缺失/错误令牌全部记账）。 */
  auditGatewayBlock(kind: "origin" | "auth"): void {
    this.auditWriter.write(
      { provider: "mcp_http", actor: "AIConsumer" },
      kind === "origin" ? "http_gate_origin" : "http_gate_auth",
      Date.now(),
      "blocked",
      [],
      kind === "origin"
        ? "非法 Origin/Host 请求已被网关拦截（403）"
        : "Bearer 令牌缺失或无效，请求已被严拒不降级（401）",
    );
  }
}

// --- 模块级解析 helpers ---

const MCP_HTTP_ENDPOINT_PATH = "/mcp";

/**
 * 本机 HTTP 端口读取（连接信息 `http_config.url` 用）：与 boot/config 同一缺省形态。
 * 不做二次合法性防御（P2 消除双源漂移）——全部到达本函数的路径（Web 服务端与 stdio
 * 入口）都已先经 `loadServerConfig()` fail-closed 校验：PORT 缺省即 3100，或为已验证
 * 的 1-65535 整数，不存在「非法 PORT 走到这里」的分支。
 */
function resolveMcpHttpPort(): number {
  return Number(process.env.PORT?.trim() || "3100");
}

/** mcp-stdio 入口绝对路径（源码运行走 .ts，编译产物 dist 运行自动走 .js）。 */
function resolveStdioEntryPath(): string {
  const tsEntry = fileURLToPath(new URL("../../mcp-stdio.ts", import.meta.url));
  if (fs.existsSync(tsEntry)) {
    return tsEntry;
  }
  return fileURLToPath(new URL("../../mcp-stdio.js", import.meta.url));
}

/** tsx CLI 真身绝对路径（不经 PATH/CWD 假设，spawn 环境无关）。 */
function resolveTxCliEntry(): string {
  return createRequire(import.meta.url).resolve("tsx/cli");
}
