import {
  MCP_CONTENT_TRUST_UNTRUSTED,
  MCP_SOURCE_TYPE_USER_NOTE,
  type McpCheckReadinessOutput,
  type McpGetConceptEvidenceOutput,
  type McpGetConceptOutput,
  type McpGetConceptRelationsOutput,
  type McpGetSourceExcerptInput,
  type McpGetSourceExcerptOutput,
  type McpSearchConceptsInput,
  type McpSearchConceptsOutput,
  SPEC_VERSION,
} from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import type { ReadModelStore, RuntimeConcept } from "../../core/read-model.js";
import {
  type McpAuditIdentity,
  McpAuditWriter,
  buildMcpNotFoundResult,
  isActiveCertifiedEdge,
  latestScannedAt,
  normalizeText,
  passesReadGate,
  peerIdOf,
  resolveMcpCorrelationId,
  sanitizeAuditQuerySnippet,
  splitSearchTerms,
  toConceptSummary,
  toRelationSummary,
} from "./gate-shared.js";

/**
 * MCP 读侧单点安全门禁（契约 06 §5.4 / R10 / EC-15 / M18 R19 / M20 ADR-100）：
 * - 唯一谓词：`lifecycle=active AND certification=certified AND format_status=valid AND mcp_accessible=1`
 *   （叠加命名令牌 `scoped_domain_ids` 交集，先过滤再计数，绝不泄露未授权概念）；
 * - 未授权/pending/invalid/不存在统一返回同形 `NOT_FOUND`；关系仅保留两端均过谓词的边；
 * - `get_source_excerpt` 读确认时落盘快照（零文件读取），摘录附 `untrusted_source_excerpt` 边界；
 * - 全部调用均落 `ai_audit_logs`（`mcp_query`，带 `token=<id>` 归因与脱敏摘要）。
 */

export interface McpReadGateDeps {
  readonly store: ReadModelStore;
  /** 审计保留天数解析（现读 `.cheeses/local-security.json`，绝不缓存）。 */
  readonly resolveRetentionDays: () => number;
  /**
   * M18（R19 / AC-R19-01）：命名令牌绑定的知识域子集（`token.scoped_domain_ids`）。
   * `undefined` = 不叠加令牌约束（legacy 本机令牌 / 设置页试测，全量全局开放域）；
   * 显式数组（含空数组 `[]`）时有效域 = 全局开放域 ∩ 本集合（fail-closed：空集恒 0 域可见）。
   */
  readonly tokenScopedDomainIds?: readonly string[];
  /** 可选读前保鲜/令牌复核钩子（stdio 独立长连接用，确保跨进程撤权/删改/轮换立即生效）。 */
  readonly beforeRead?: () => void;
}

export class McpReadGate {
  private readonly store: ReadModelStore;
  private readonly auditWriter: McpAuditWriter;
  private readonly scopedDomainSet: ReadonlySet<string> | null;
  private readonly beforeRead?: () => void;

  constructor(deps: McpReadGateDeps) {
    this.store = deps.store;
    this.auditWriter = new McpAuditWriter(deps.store, deps.resolveRetentionDays);
    this.scopedDomainSet =
      deps.tokenScopedDomainIds !== undefined ? new Set(deps.tokenScopedDomainIds) : null;
    this.beforeRead = deps.beforeRead;
  }

  /** 授权概念内存镜像（先过滤：本函数是全部列表/计数类查询的唯一数据源）。 */
  listAuthorizedConcepts(): RuntimeConcept[] {
    this.beforeRead?.();
    const authorized: RuntimeConcept[] = [];
    for (const record of this.store.conceptsById.values()) {
      if (this.passesReadGateWithScope(record)) {
        authorized.push(record);
      }
    }
    return authorized;
  }

  /** 按 ID 门禁判定：库内存在但未过谓词（未授权/pending/invalid/令牌域外）与真不存在同样返回 undefined。 */
  findAuthorizedConcept(conceptId: string): RuntimeConcept | undefined {
    this.beforeRead?.();
    const record = this.store.getConceptById(conceptId);
    if (!record || !this.passesReadGateWithScope(record)) {
      return undefined;
    }
    return record;
  }

  /**
   * 有效开放知识域计数（M18：命名令牌取 `全局开放域 ∩ 令牌域` 交集基数；legacy 取全局开放域）。
   */
  countAuthorizedDomains(): number {
    this.beforeRead?.();
    const allowed = this.store.getAccessPolicyState().access_policy.mcp_exposure.allowed_domain_ids;
    const scoped = this.scopedDomainSet;
    if (!scoped) {
      return allowed.length;
    }
    return allowed.filter((domainId) => scoped.has(domainId)).length;
  }

  countAuthorizedConcepts(): number {
    return this.listAuthorizedConcepts().length;
  }

  /** 概念可检索词条（名称 + 别名 + 标签，供确定性可答性匹配复用）。 */
  conceptSearchTerms(record: RuntimeConcept): string[] {
    return [...record.concept.aliases, ...record.concept.tags, record.concept.name];
  }

  /** 读侧门禁唯一谓词 + M18 令牌域交集（概念全部所属域均须落在有效开放域集合内）。 */
  private passesReadGateWithScope(record: RuntimeConcept): boolean {
    if (!passesReadGate(record)) {
      return false;
    }
    const scoped = this.scopedDomainSet;
    if (!scoped) {
      return true;
    }
    return (
      record.concept.domain_ids.length > 0 &&
      record.concept.domain_ids.every((domainId) => scoped.has(domainId))
    );
  }

  // --- L0：check_readiness ---

  async checkReadiness(identity: McpAuditIdentity): Promise<McpCheckReadinessOutput> {
    const startedAt = Date.now();
    const authorizedDomainsCount = this.countAuthorizedDomains();
    const authorizedConceptsCount = this.countAuthorizedConcepts();
    this.audit(
      identity,
      "check_readiness",
      startedAt,
      "ok",
      [],
      `开放域 ${authorizedDomainsCount} / 开放概念 ${authorizedConceptsCount}`,
    );
    return {
      ready: true,
      spec_version: SPEC_VERSION,
      ontology_version: this.store.getMeta().currentOntologyVersion,
      last_scanned_at: latestScannedAt(this.store),
      authorized_domains_count: authorizedDomainsCount,
      authorized_concepts_count: authorizedConceptsCount,
      correlation_id: resolveMcpCorrelationId(),
    };
  }

  // --- L0：search_concepts（先过滤再计数分页，AC-R10-03） ---

  async searchConcepts(
    identity: McpAuditIdentity,
    input: McpSearchConceptsInput,
  ): Promise<McpSearchConceptsOutput> {
    const startedAt = Date.now();
    const matched = this.matchAuthorizedConcepts(this.listAuthorizedConcepts(), input.query);
    const page = matched
      .slice(input.offset, input.offset + input.limit)
      .map((record) => toConceptSummary(record));
    this.audit(
      identity,
      "search_concepts",
      startedAt,
      "ok",
      page.map((concept) => concept.id),
      `query="${sanitizeAuditQuerySnippet(input.query)}"，过滤后命中 ${matched.length} 条（先滤后计），本页 ${page.length} 条`,
    );
    return {
      total: matched.length,
      truncated: input.offset + page.length < matched.length,
      concepts: page,
      correlation_id: resolveMcpCorrelationId(),
    };
  }

  /** 确定性查询匹配：全部词元均命中（名称/别名/标签/简介/要点子串）才计入。 */
  matchAuthorizedConcepts(authorized: readonly RuntimeConcept[], query: string): RuntimeConcept[] {
    const terms = splitSearchTerms(query);
    if (terms.length === 0) {
      return [];
    }
    return authorized.filter((record) => {
      const haystack = normalizeText(
        [
          record.concept.name,
          ...record.concept.aliases,
          ...record.concept.tags,
          record.concept.summary,
          ...record.concept.key_points,
        ].join(" "),
      );
      return terms.every((term) => haystack.includes(term));
    });
  }

  // --- L1：get_concept ---

  async getConcept(identity: McpAuditIdentity, conceptId: string): Promise<McpGetConceptOutput> {
    const startedAt = Date.now();
    const record = this.findAuthorizedConcept(conceptId);
    if (!record) {
      this.auditDetailQuery(identity, "get_concept", startedAt, conceptId);
      return buildMcpNotFoundResult();
    }
    this.audit(identity, "get_concept", startedAt, "ok", [record.concept.id], "详情读取 1 条");
    return {
      status: "FOUND",
      concept: toConceptSummary(record),
      correlation_id: resolveMcpCorrelationId(),
    };
  }

  // --- L1：get_concept_relations（仅返回两端点均过谓词的边，防借边探测） ---

  async getConceptRelations(
    identity: McpAuditIdentity,
    conceptId: string,
  ): Promise<McpGetConceptRelationsOutput> {
    const startedAt = Date.now();
    const record = this.findAuthorizedConcept(conceptId);
    if (!record) {
      this.auditDetailQuery(identity, "get_concept_relations", startedAt, conceptId);
      return buildMcpNotFoundResult();
    }
    const relations = this.store
      .getRelationsForConcept(conceptId)
      .filter((relation) => isActiveCertifiedEdge(relation))
      .filter((relation) => this.findAuthorizedConcept(peerIdOf(relation, conceptId)) !== undefined)
      .map((relation) =>
        toRelationSummary(
          relation,
          conceptId,
          (peerId) => this.findAuthorizedConcept(peerId)?.concept.name ?? "",
        ),
      );
    this.audit(
      identity,
      "get_concept_relations",
      startedAt,
      "ok",
      [record.concept.id, ...relations.map((relation) => relation.peer_id)],
      `可见关系 ${relations.length} 条（对端未授权整条隐藏）`,
    );
    return {
      status: "FOUND",
      concept_id: record.concept.id,
      relations,
      correlation_id: resolveMcpCorrelationId(),
    };
  }

  // --- L1：get_concept_evidence ---

  async getConceptEvidence(
    identity: McpAuditIdentity,
    conceptId: string,
  ): Promise<McpGetConceptEvidenceOutput> {
    const startedAt = Date.now();
    const record = this.findAuthorizedConcept(conceptId);
    if (!record) {
      this.auditDetailQuery(identity, "get_concept_evidence", startedAt, conceptId);
      return buildMcpNotFoundResult();
    }
    this.audit(
      identity,
      "get_concept_evidence",
      startedAt,
      "ok",
      [record.concept.id],
      `出处证据 ${record.concept.evidence.length} 条`,
    );
    return {
      status: "FOUND",
      concept_id: record.concept.id,
      evidence: record.concept.evidence.map((entry) => ({
        ...entry,
        content_trust: MCP_CONTENT_TRUST_UNTRUSTED,
        source_type: MCP_SOURCE_TYPE_USER_NOTE,
      })),
      correlation_id: resolveMcpCorrelationId(),
    };
  }

  // --- L2：get_source_excerpt（M18：一律读确认时落盘的 evidence.excerpt 快照，AC-R19-01） ---

  async getSourceExcerpt(
    identity: McpAuditIdentity,
    input: McpGetSourceExcerptInput,
  ): Promise<McpGetSourceExcerptOutput> {
    const startedAt = Date.now();
    const record = this.findAuthorizedConcept(input.concept_id);
    const evidence = record?.concept.evidence.find(
      (entry) => entry.document_id === input.document_id && entry.locator === input.locator,
    );
    if (!record || !evidence) {
      // 概念未授权或定位不对应任何真实证据条目：统一 NOT_FOUND + 审计 blocked（EC-15）。
      this.audit(
        identity,
        "get_source_excerpt",
        startedAt,
        "blocked",
        [input.concept_id, input.document_id],
        "定位不存在或不可访问，已按未找到伪装响应",
      );
      return buildMcpNotFoundResult();
    }

    // v1.3 P0-2 数据门沿用（M18 快照化后仍纯 store 判定、零文件读取）：证据来源文档
    // 已拉黑/排除 → 与原文读取时代同口径 NOT_FOUND；登记文档已删除（证据成孤儿）同口径。
    const registeredDoc = this.store.getDocumentById(evidence.document_id);
    const ignorePaths = this.store.getOntology().ignore_paths;
    const sourceBlacklisted =
      !registeredDoc ||
      registeredDoc.document.excluded_by_blacklist ||
      isBlacklistedRelPath(registeredDoc.document.relative_path, ignorePaths);
    if (sourceBlacklisted) {
      this.audit(
        identity,
        "get_source_excerpt",
        startedAt,
        "blocked",
        [record.concept.id, evidence.document_id],
        "证据来源文档位于已排除目录或已不存在（数据门拒绝）",
      );
      return buildMcpNotFoundResult();
    }

    const line = Number(evidence.locator.slice(1));
    // ADR-094 / AC-R19-01：摘录一律取确认时落盘快照（绝不重读原文正文，零文件访问）；
    // drifted 仍由文件哈希状态比对得出（store 文档同步态投影）。
    const runtimeDoc = this.store.getDocumentById(evidence.document_id);
    const drifted = runtimeDoc?.document.status === "drifted";
    this.audit(
      identity,
      "get_source_excerpt",
      startedAt,
      "ok",
      [record.concept.id, evidence.document_id],
      `快照摘录 ${evidence.locator}（drifted=${drifted}）`,
    );
    return {
      status: "FOUND",
      concept_id: record.concept.id,
      document_id: evidence.document_id,
      locator: evidence.locator,
      excerpt: evidence.excerpt,
      relative_path: evidence.relative_path,
      line,
      drifted,
      ontology_version: record.concept.ontology_version,
      content_trust: MCP_CONTENT_TRUST_UNTRUSTED,
      source_type: MCP_SOURCE_TYPE_USER_NOTE,
      correlation_id: resolveMcpCorrelationId(),
    };
  }

  // --- 审计（契约 06 §5.2 ai_audit_logs：仅 ID 与脱敏摘要，绝不写原文正文） ---

  /** L1 详情类统一「未找到」审计：真不存在 → ok；库内存在但未过谓词 → blocked（EC-15）。 */
  private auditDetailQuery(
    identity: McpAuditIdentity,
    operation: string,
    startedAt: number,
    conceptId: string,
  ): void {
    const existsInStore = this.store.getConceptById(conceptId) !== undefined;
    this.audit(
      identity,
      operation,
      startedAt,
      existsInStore ? "blocked" : "ok",
      [conceptId],
      "目标不存在或当前不可访问",
    );
  }

  private audit(
    identity: McpAuditIdentity,
    operation: string,
    startedAt: number,
    status: "ok" | "blocked" | "error",
    refIds: readonly string[],
    detailSummary: string,
  ): void {
    this.auditWriter.write(identity, operation, startedAt, status, refIds, detailSummary);
  }
}
