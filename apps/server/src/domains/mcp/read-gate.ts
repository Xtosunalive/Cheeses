import fs from "node:fs";
import path from "node:path";
import {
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
import type { ReadModelStore, RuntimeConcept, RuntimeRelation } from "../../core/read-model.js";
import {
  MCP_NOT_FOUND_RESULT,
  type McpAuditIdentity,
  McpAuditWriter,
  isActiveCertifiedEdge,
  normalizeText,
  passesReadGate,
  peerIdOf,
  readLineAt,
  splitSearchTerms,
  toConceptSummary,
} from "./gate-shared.js";

/**
 * MCP 读侧单点安全门禁（契约 06 §5.4 数据门铁律 / R10 / AC-R10-03 / EC-15 / v1.3 ADR-073）：
 * - 全部 MCP 工具查询共用唯一谓词 `lifecycle=active AND certification=certified AND
 *   format_status=valid AND mcp_accessible=1`（门禁列唯一由 core/policy 按
 *   `access_policy.mcp_exposure` 投影），先过滤再计数（`search_concepts` 的
 *   `total` 严格等于过滤后授权数，LIMIT/OFFSET 在过滤后应用）；
 * - 按 ID 查询未开放域 / `pending` / `invalid` / 真不存在时一律返回同一
 *   `NOT_FOUND` 形态（越权与不存在完全不可区分，防存在性探测）；
 * - `get_concept_relations` 仅返回两端点均过谓词的边（对端未授权整条隐藏，防借边探测）；
 * - `get_source_excerpt` 仅按概念真实内嵌 `evidence[]` 定位，`fs.realpathSync` 沙箱
 *   核验目标文件必须在库内且与证据记录一致，越界路径一律 NOT_FOUND 并记审计 blocked；
 * - 每次工具调用（成功 / 真不存在 / 越权阻断）均 `appendAiAuditLog`（category
 *   `mcp_query`，绝不写原文正文，带保留天数清理）。
 */

export interface McpReadGateDeps {
  readonly store: ReadModelStore;
  /** 库根 realpath（realpath 沙箱边界；组合根已在创建时 fs.realpathSync）。 */
  readonly libraryRealDir: string;
  /** 审计保留天数解析（现读 `.cheeses/local-security.json`，绝不缓存）。 */
  readonly resolveRetentionDays: () => number;
  /** 可选读前保鲜/令牌复核钩子（stdio 独立长连接用，确保跨进程撤权/删改/轮换立即生效）。 */
  readonly beforeRead?: () => void;
}

export class McpReadGate {
  private readonly store: ReadModelStore;
  private readonly libraryRealDir: string;
  private readonly auditWriter: McpAuditWriter;
  private readonly beforeRead?: () => void;

  constructor(deps: McpReadGateDeps) {
    this.store = deps.store;
    this.libraryRealDir = deps.libraryRealDir;
    this.auditWriter = new McpAuditWriter(deps.store, deps.resolveRetentionDays);
    this.beforeRead = deps.beforeRead;
  }

  /** 授权概念内存镜像（先过滤：本函数是全部列表/计数类查询的唯一数据源）。 */
  listAuthorizedConcepts(): RuntimeConcept[] {
    this.beforeRead?.();
    const authorized: RuntimeConcept[] = [];
    for (const record of this.store.conceptsById.values()) {
      if (passesReadGate(record)) {
        authorized.push(record);
      }
    }
    return authorized;
  }

  /** 按 ID 门禁判定：库内存在但未过谓词（未授权/pending/invalid）与真不存在同样返回 undefined。 */
  findAuthorizedConcept(conceptId: string): RuntimeConcept | undefined {
    this.beforeRead?.();
    const record = this.store.getConceptById(conceptId);
    if (!record || !passesReadGate(record)) {
      return undefined;
    }
    return record;
  }

  /** 开放知识域计数（v1.3：`access_policy.mcp_exposure.allowed_domain_ids` 生效清单）。 */
  countAuthorizedDomains(): number {
    this.beforeRead?.();
    return this.store.getAccessPolicyState().access_policy.mcp_exposure.allowed_domain_ids.length;
  }

  countAuthorizedConcepts(): number {
    return this.listAuthorizedConcepts().length;
  }

  /** 概念可检索词条（名称 + 别名 + 标签，供确定性可答性匹配复用）。 */
  conceptSearchTerms(record: RuntimeConcept): string[] {
    return [...record.concept.aliases, ...record.concept.tags, record.concept.name];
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
      authorized_domains_count: authorizedDomainsCount,
      authorized_concepts_count: authorizedConceptsCount,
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
      `过滤后命中 ${matched.length} 条（先滤后计），本页 ${page.length} 条`,
    );
    return { total: matched.length, concepts: page };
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
      return MCP_NOT_FOUND_RESULT;
    }
    this.audit(identity, "get_concept", startedAt, "ok", [record.concept.id], "详情读取 1 条");
    return { status: "FOUND", concept: toConceptSummary(record) };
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
      return MCP_NOT_FOUND_RESULT;
    }
    const relations = this.store
      .getRelationsForConcept(conceptId)
      .filter((relation) => isActiveCertifiedEdge(relation))
      .filter((relation) => this.findAuthorizedConcept(peerIdOf(relation, conceptId)) !== undefined)
      .map((relation) => toRelationSummary(relation, conceptId, this));
    this.audit(
      identity,
      "get_concept_relations",
      startedAt,
      "ok",
      [record.concept.id, ...relations.map((relation) => relation.peer_id)],
      `可见关系 ${relations.length} 条（对端未授权整条隐藏）`,
    );
    return { status: "FOUND", concept_id: record.concept.id, relations };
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
      return MCP_NOT_FOUND_RESULT;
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
      evidence: [...record.concept.evidence],
    };
  }

  // --- L2：get_source_excerpt（realpath 沙箱 + drifted 警示，AC-R10-04） ---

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
      return MCP_NOT_FOUND_RESULT;
    }

    const sandbox = this.resolveEvidenceFile(evidence.relative_path, evidence.document_id);
    if (!sandbox.ok) {
      // 沙箱越界/登记不一致属主动越权尝试：统一记 blocked（EC-15）。
      this.audit(
        identity,
        "get_source_excerpt",
        startedAt,
        "blocked",
        [record.concept.id, evidence.document_id],
        sandbox.reason,
      );
      return MCP_NOT_FOUND_RESULT;
    }

    const line = Number(evidence.locator.slice(1));
    const excerpt = readLineAt(sandbox.absolutePath, line);
    if (excerpt === null) {
      this.audit(
        identity,
        "get_source_excerpt",
        startedAt,
        "error",
        [record.concept.id, evidence.document_id],
        "原文行号超出当前文档范围或文件不可读",
      );
      return MCP_NOT_FOUND_RESULT;
    }

    const runtimeDoc = this.store.getDocumentById(evidence.document_id);
    const drifted = runtimeDoc?.document.status === "drifted";
    this.audit(
      identity,
      "get_source_excerpt",
      startedAt,
      "ok",
      [record.concept.id, evidence.document_id],
      `沙箱读取 ${evidence.locator}（drifted=${drifted}）`,
    );
    return {
      status: "FOUND",
      concept_id: record.concept.id,
      document_id: evidence.document_id,
      locator: evidence.locator,
      excerpt,
      relative_path: evidence.relative_path,
      line,
      drifted,
    };
  }

  /**
   * realpath 沙箱核验（Rule 1 / AC-R10-04）：目标真实路径必须仍在库内、库内登记的
   * 同相对路径文档存在且 document_id 与证据记录一致，杜绝越界路径与伪造定位。
   */
  private resolveEvidenceFile(
    relativePath: string,
    documentId: string,
  ): { ok: true; absolutePath: string } | { ok: false; reason: string } {
    let realFile: string;
    try {
      realFile = fs.realpathSync(path.join(this.libraryRealDir, relativePath));
    } catch {
      return { ok: false, reason: "证据目标文件无法定位（沙箱拒绝）" };
    }
    const inside =
      realFile === this.libraryRealDir || realFile.startsWith(this.libraryRealDir + path.sep);
    if (!inside) {
      return { ok: false, reason: "证据目标文件越出知识库（沙箱拒绝）" };
    }
    const registered = this.store.getDocumentByRelPath(relativePath);
    if (!registered || registered.document.id !== documentId) {
      return { ok: false, reason: "证据相对路径与登记文档不一致（沙箱拒绝）" };
    }
    // v1.3（ADR-073）：MCP 暴露门禁收口在概念级 `mcp_accessible` 谓词（与 get_concept_evidence
    // 同口径）；来源文档侧仍强制黑名单零可见（ignore_paths 对 MCP 完全不可见）。
    const ignorePaths = this.store.getOntology().ignore_paths;
    if (
      registered.document.excluded_by_blacklist ||
      isBlacklistedRelPath(registered.document.relative_path, ignorePaths)
    ) {
      return { ok: false, reason: "证据来源文档位于已排除目录（数据门拒绝）" };
    }
    return { ok: true, absolutePath: realFile };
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

// --- 模块级纯函数 ---

function toRelationSummary(relation: RuntimeRelation, conceptId: string, gate: McpReadGate) {
  const peerId = peerIdOf(relation, conceptId);
  return {
    id: relation.id,
    relation_type: relation.relation_type,
    direction: (relation.source_id === conceptId ? "outgoing" : "incoming") as
      | "outgoing"
      | "incoming",
    peer_id: peerId,
    peer_name: gate.findAuthorizedConcept(peerId)?.concept.name ?? "",
    rationale: relation.rationale,
  };
}
