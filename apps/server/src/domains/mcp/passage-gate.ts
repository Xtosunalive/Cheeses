import {
  type AccessPolicy,
  type ContextLayerDetailLevel,
  type IgnorePathEntry,
  MCP_CONTENT_TRUST_UNTRUSTED,
  MCP_SOURCE_TYPE_USER_NOTE,
  type McpPassageContextInput,
  type McpPassageContextOutput,
  type McpPassageItem,
  type McpPreviewQueryRequest,
  type McpPreviewQueryResponse,
  type McpSearchPassagesInput,
  type McpSearchPassagesOutput,
  type PassageExposurePolicy,
  type PassageRecallRoute,
  type PassageRecord,
  type PassageSearchDegradedReason,
} from "@cheeses/shared";
import {
  isPassageDocAuthorizedForMcp,
  resolvePassageExposurePolicy,
} from "../../core/passage-exposure.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { PassageRetrievalService } from "../passages/index.js";
import type { SummaryProjectionService } from "../summary/index.js";
import {
  type McpAuditIdentity,
  type McpAuditWriter,
  buildMcpNotFoundResult,
  resolveMcpCorrelationId,
  sanitizeAuditQuerySnippet,
  truncatePassageExcerpt,
} from "./gate-shared.js";

/**
 * v3.8 W4 MCP 原段直达单点安全门禁（`search_passages` / `get_passage_context` /
 * `previewPassages` 共用同一套目录授权、黑名单、成员私有隔离与软截断逻辑）：
 * - 先按 `isPassageDocAuthorizedForMcp` 过滤，再计算 `total` 与分页切片（不泄露未授权计数）；
 * - 越权、目录未开启、被排除或不存在统一返回同形 `NOT_FOUND`；
 * - 全部输出均标注 `content_trust="untrusted_source_excerpt"` 与 `source_type="user_note"`；
 * - 全部调用均落 `ai_audit_logs`（`mcp_query`，带 `token=<id>` 与脱敏摘要）。
 */

export interface McpPassageGateDeps {
  readonly store: ReadModelStore;
  readonly auditWriter: McpAuditWriter;
  readonly beforeRead?: () => void;
  readonly getPassageRetrieval: () => PassageRetrievalService | undefined;
  readonly getSummaryProjection: () => SummaryProjectionService | undefined;
}

export interface AuthorizedMemoryPassageSearchResult {
  readonly enabled: boolean;
  readonly items: readonly PassageRecord[];
  readonly total: number;
  readonly truncated: boolean;
  readonly recall_route?: PassageRecallRoute;
  readonly degraded_reason?: PassageSearchDegradedReason;
}

export class McpPassageGate {
  constructor(private readonly deps: McpPassageGateDeps) {}

  private resolvePrimaryOwnerUserId(): string | null {
    return this.deps.store.getDefaultOwnerUserId?.() ?? null;
  }

  async searchPassages(
    identity: McpAuditIdentity,
    input: McpSearchPassagesInput,
  ): Promise<McpSearchPassagesOutput> {
    const { result } = await this.executeSearch(identity, input);
    return result;
  }

  async previewPassages(input: McpPreviewQueryRequest): Promise<McpPreviewQueryResponse> {
    const { result, exposure } = await this.executeSearch(
      { provider: "mcp_http", actor: "LocalOwner", token_id: "web-preview" },
      input,
    );
    return {
      enabled: exposure.enabled,
      allowed_dir_prefixes: [...exposure.allowed_dir_prefixes],
      ...result,
    };
  }

  /** v3.15 `search_memory` 专用只读原段门：复用目录授权、排除过滤与检索状态，不重复写 `search_passages` 审计。 */
  async searchAuthorizedPassagesForMemory(
    query: string,
    limit: number,
  ): Promise<AuthorizedMemoryPassageSearchResult> {
    const raw = await this.queryAuthorizedPassages({ query, limit, offset: 0 });
    if (!raw.exposure.enabled || raw.exposure.allowed_dir_prefixes.length === 0) {
      return { enabled: false, items: [], total: 0, truncated: false };
    }
    return {
      enabled: true,
      items: raw.authorizedItems,
      total: raw.total,
      truncated: raw.authorizedItems.length < raw.total,
      ...(raw.recall_route ? { recall_route: raw.recall_route } : {}),
      ...(raw.degraded_reason ? { degraded_reason: raw.degraded_reason } : {}),
    };
  }

  async getPassageContext(
    identity: McpAuditIdentity,
    input: McpPassageContextInput,
  ): Promise<McpPassageContextOutput> {
    const startedAt = Date.now();
    this.deps.beforeRead?.();
    const accessPolicy = this.deps.store.getAccessPolicyState().access_policy;
    const ignorePaths = this.deps.store.getOntology().ignore_paths;
    const exposure = resolvePassageExposurePolicy(accessPolicy);
    const passageRetrieval = this.deps.getPassageRetrieval();

    const rawContext =
      exposure.enabled && passageRetrieval
        ? passageRetrieval.getContext(input.passage_id, input.before, input.after)
        : null;
    const targetDoc = rawContext
      ? this.deps.store.getDocumentById(rawContext.target.document_id)
      : undefined;
    const authorized =
      exposure.enabled &&
      rawContext !== null &&
      isPassageDocAuthorizedForMcp(
        targetDoc?.document,
        accessPolicy,
        ignorePaths,
        this.resolvePrimaryOwnerUserId(),
      );

    if (!authorized || !rawContext) {
      const existsInPassages = Boolean(this.deps.store.passages?.getById(input.passage_id));
      this.deps.auditWriter.write(
        identity,
        "get_passage_context",
        startedAt,
        existsInPassages ? "blocked" : "ok",
        [input.passage_id],
        "原段不存在或当前不可访问",
      );
      return buildMcpNotFoundResult();
    }

    const target = this.formatPassageItem(
      rawContext.target,
      input.detail_level,
      accessPolicy,
      ignorePaths,
    );
    const before = rawContext.before.map((item) =>
      this.formatPassageItem(item, input.detail_level, accessPolicy, ignorePaths),
    );
    const after = rawContext.after.map((item) =>
      this.formatPassageItem(item, input.detail_level, accessPolicy, ignorePaths),
    );
    const anyTruncated = [target, ...before, ...after].some((item) => item.truncated);

    this.deps.auditWriter.write(
      identity,
      "get_passage_context",
      startedAt,
      "ok",
      [target.passage_id, target.document_id],
      `原段上下文 ${target.passage_id}（before=${before.length}, after=${after.length}, truncated=${anyTruncated}）`,
    );

    return {
      status: "FOUND",
      target,
      before,
      after,
      detail_level: input.detail_level,
      content_trust: MCP_CONTENT_TRUST_UNTRUSTED,
      source_type: MCP_SOURCE_TYPE_USER_NOTE,
      correlation_id: resolveMcpCorrelationId(),
    };
  }

  private async queryAuthorizedPassages(input: {
    readonly query: string;
    readonly limit: number;
    readonly offset: number;
    readonly dir_prefix?: string;
  }) {
    this.deps.beforeRead?.();
    const accessPolicy = this.deps.store.getAccessPolicyState().access_policy;
    const ignorePaths = this.deps.store.getOntology().ignore_paths;
    const exposure = resolvePassageExposurePolicy(accessPolicy);
    const empty = (serviceReady: boolean) => ({
      accessPolicy,
      ignorePaths,
      exposure,
      serviceReady,
      authorizedItems: [] as PassageRecord[],
      total: 0,
      recall_route: undefined as PassageRecallRoute | undefined,
      degraded_reason: undefined as PassageSearchDegradedReason | undefined,
    });
    if (!exposure.enabled || exposure.allowed_dir_prefixes.length === 0) return empty(true);
    const passageRetrieval = this.deps.getPassageRetrieval();
    if (!passageRetrieval) return empty(false);
    const primaryOwner = this.resolvePrimaryOwnerUserId();
    const isAllowed = (doc: Parameters<typeof isPassageDocAuthorizedForMcp>[0]) =>
      isPassageDocAuthorizedForMcp(doc, accessPolicy, ignorePaths, primaryOwner);
    const res = await passageRetrieval.search(
      { q: input.query, limit: input.limit, tutorial_mode: false, dir_prefix: input.dir_prefix },
      undefined,
      {
        candidatePredicate: (doc) => isAllowed(doc.document),
        offsetOverride: input.offset,
        includeConceptAliases: false,
      },
    );
    const authorizedItems = res.items.filter((item) =>
      isAllowed(this.deps.store.getDocumentById(item.document_id)?.document),
    );
    return {
      accessPolicy,
      ignorePaths,
      exposure,
      serviceReady: true,
      authorizedItems,
      total: res.total,
      recall_route: res.recall_route,
      degraded_reason: res.degraded_reason,
    };
  }

  private async executeSearch(
    identity: McpAuditIdentity,
    input: McpSearchPassagesInput,
  ): Promise<{
    readonly result: McpSearchPassagesOutput;
    readonly exposure: PassageExposurePolicy;
  }> {
    const startedAt = Date.now();
    const raw = await this.queryAuthorizedPassages({
      query: input.query,
      limit: input.limit,
      offset: input.offset,
      dir_prefix: input.dir_prefix,
    });
    const { accessPolicy, ignorePaths, exposure, serviceReady, authorizedItems, total } = raw;
    const disabled = !exposure.enabled || exposure.allowed_dir_prefixes.length === 0;
    if (disabled || !serviceReady) {
      this.deps.auditWriter.write(
        identity,
        "search_passages",
        startedAt,
        "ok",
        [],
        disabled ? "目录原段授权未开启，返回 0 条" : "原段检索服务未就绪，返回 0 条",
      );
      return {
        exposure,
        result: {
          items: [],
          total: 0,
          truncated: false,
          detail_level: input.detail_level,
          content_trust: MCP_CONTENT_TRUST_UNTRUSTED,
          source_type: MCP_SOURCE_TYPE_USER_NOTE,
          correlation_id: resolveMcpCorrelationId(),
        },
      };
    }

    const items = authorizedItems.map((item) =>
      this.formatPassageItem(item, input.detail_level, accessPolicy, ignorePaths),
    );
    const truncated = input.offset + items.length < total || items.some((item) => item.truncated);

    this.deps.auditWriter.write(
      identity,
      "search_passages",
      startedAt,
      "ok",
      items.map((item) => item.passage_id),
      `query="${sanitizeAuditQuerySnippet(input.query)}"，过滤后命中 ${total} 条（先滤后计），本页 ${items.length} 条`,
    );

    return {
      exposure,
      result: {
        items,
        total,
        truncated,
        detail_level: input.detail_level,
        ...(raw.recall_route ? { recall_route: raw.recall_route } : {}),
        ...(raw.degraded_reason ? { degraded_reason: raw.degraded_reason } : {}),
        content_trust: MCP_CONTENT_TRUST_UNTRUSTED,
        source_type: MCP_SOURCE_TYPE_USER_NOTE,
        correlation_id: resolveMcpCorrelationId(),
      },
    };
  }

  private formatPassageItem(
    item: PassageRecord,
    detailLevel: ContextLayerDetailLevel,
    accessPolicy: AccessPolicy | undefined,
    ignorePaths: readonly IgnorePathEntry[],
  ): McpPassageItem {
    const summaryProjection = this.deps.getSummaryProjection();
    const isDocAllowed = (_relativePath: string, docId: string): boolean =>
      isPassageDocAuthorizedForMcp(
        this.deps.store.getDocumentById(docId)?.document,
        accessPolicy,
        ignorePaths,
        this.resolvePrimaryOwnerUserId(),
      );
    const summary = summaryProjection
      ? summaryProjection.getMcpPassageSummary(item.passage_id, detailLevel, isDocAllowed)
      : null;

    let rawExcerpt: string;
    if (detailLevel === "l0") {
      rawExcerpt = summary?.status === "ready" && summary.l0 ? summary.l0 : item.content;
    } else if (detailLevel === "l1") {
      rawExcerpt =
        summary?.status === "ready"
          ? summary.l0 || summary.l1_facts.join("；") || item.content
          : item.content;
    } else {
      rawExcerpt = summary?.l2_excerpt ?? item.content;
    }

    const { text: excerpt, truncated } = truncatePassageExcerpt(rawExcerpt);
    return {
      passage_id: item.passage_id,
      document_id: item.document_id,
      relative_path: item.relative_path,
      document_title: item.document_title,
      heading_path: [...item.heading_path],
      start_line: item.start_line,
      end_line: item.end_line,
      detail_level: detailLevel,
      excerpt,
      truncated,
      content_trust: MCP_CONTENT_TRUST_UNTRUSTED,
      source_type: MCP_SOURCE_TYPE_USER_NOTE,
      ...(summary ? { l0: summary.l0, summary_status: summary.status } : {}),
      ...(detailLevel !== "l0" && summary ? { l1_facts: summary.l1_facts } : {}),
      ...(item.recall_source ? { recall_source: item.recall_source } : {}),
    };
  }
}
