import {
  API_PATHS,
  type AcknowledgeDocumentResponse,
  type AddIgnorePathRequest,
  type AuditLogsQuery,
  type AuditLogsResponse,
  type BatchConfirmConceptsResponse,
  type BatchPendingKeysRequest,
  type BatchRejectConceptsResponse,
  type ConceptDetailResponse,
  type ConceptWakeupResponse,
  type ConceptWriteResponse,
  type ConfirmConceptRequest,
  type CreateConceptRequest,
  type CreateDomainRequest,
  type CreatePiiItemRequest,
  type CreateRelationRequest,
  type CreateRelationResponse,
  type DeleteDomainResponse,
  type DeletePiiItemRequest,
  type DeleteRelationResponse,
  type DocumentDetailResponse,
  type DocumentsTreeQuery,
  type DocumentsTreeResponse,
  type DomainWriteResponse,
  type GetAccessPolicyResponse,
  type GetSettingsResponse,
  type GraphResponse,
  type IgnorePathsResponse,
  type ListConceptsQuery,
  type ListConceptsResponse,
  type ListDomainsResponse,
  type PendingConceptDetailResponse,
  type ProposalQueuedResponse,
  type RebuildIndexResponse,
  type RejectConceptRequest,
  type RejectConceptResponse,
  type RelationType,
  type RemoveIgnorePathRequest,
  type ScanLibraryResponse,
  type SearchResponse,
  type SecuritySettingsResponse,
  type StashPendingConceptRequest,
  type StashPendingConceptResponse,
  type SystemStatusResponse,
  type UpdateAccessPolicyRequest,
  type UpdateAccessPolicyResponse,
  type UpdateAuditRetentionRequest,
  type UpdateConceptRequest,
  type UpdateDomainRequest,
  type UpdatePiiItemRequest,
  type UpdatePiiSettingsRequest,
  type UpdateWatcherResponse,
  apiPathHelpers,
} from "@cheeses/shared";
import { aiApiClient } from "./api-client-ai";
import { requestJson, withQuery } from "./api-client-core";
import { librariesApiClient } from "./api-client-libraries";
import { m15ApiClient } from "./api-client-m15";
import { m16ApiClient } from "./api-client-m16";
import { m17ApiClient } from "./api-client-m17";
import { m23ApiClient } from "./api-client-m23";
import { m24ApiClient } from "./api-client-m24";
import { m25ApiClient } from "./api-client-m25";
import { mcpApiClient } from "./api-client-mcp";
import { v37ApiClient } from "./api-client-v37";

// 唯一 HTTP 错误类型仍从本模块出口，既有 `import { ApiClientError, apiClient }` 调用方零改动。
export {
  ApiClientError,
  bumpLibraryGeneration,
  getExpectedLibraryId,
  getLibraryGeneration,
  setExpectedLibraryId,
} from "./api-client-core";

export const apiClient = {
  ...librariesApiClient,
  // AI 域方法（发现 / 综述 / 归并建议 / 候选关系）拆分维护于 api-client-ai.ts，此处原样并入。
  ...aiApiClient,
  // MCP 域方法（连接信息 / 令牌重置 / 命中测试）拆分维护于 api-client-mcp.ts，此处原样并入。
  ...mcpApiClient,
  // v2.0 M15 方法（认证 / 组织与账号 / 整包备份恢复 / 审计链校验）拆分维护于 api-client-m15.ts。
  ...m15ApiClient,
  // v2.0 M16 方法（数据源作者 / Glossary 域资产与 Steward / 概念观测与活动流）拆分维护于 api-client-m16.ts。
  ...m16ApiClient,
  // v2.0 M17 方法（协同治理提案与增量游标轮询）拆分维护于 api-client-m17.ts。
  ...m17ApiClient,
  // v3.0 M23 方法（确定性建库辅助：去重候选 / 建图建议与写入前预览）拆分维护于 api-client-m23.ts。
  ...m23ApiClient,
  // v3.0 M24 方法（可选概念类型注册表 / 治理清理清单）拆分维护于 api-client-m24.ts。
  ...m24ApiClient,
  // v3.1 M25 方法（全局别名词典 / 多跳影响预览 / 图谱分量与远簇提示 / 概念分组汇总）拆分维护于 api-client-m25.ts。
  ...m25ApiClient,
  // v3.7 方法（自动整理持续许可 / 对照原文知识包）拆分维护于 api-client-v37.ts。
  ...v37ApiClient,

  getSystemStatus(): Promise<SystemStatusResponse> {
    return requestJson<SystemStatusResponse>(API_PATHS.SYSTEM_STATUS);
  },

  scanLibrary(): Promise<ScanLibraryResponse> {
    return requestJson<ScanLibraryResponse>(API_PATHS.LIBRARY_SCAN, {
      method: "POST",
    });
  },

  rebuildIndex(): Promise<RebuildIndexResponse> {
    return requestJson<RebuildIndexResponse>(API_PATHS.LIBRARY_REBUILD_INDEX, {
      method: "POST",
    });
  },

  listConcepts(query?: Partial<ListConceptsQuery>): Promise<ListConceptsResponse> {
    const url = withQuery(API_PATHS.CONCEPTS, {
      status: query?.status,
      tag: query?.tag,
      domain_id: query?.domain_id,
      group_by: query?.group_by,
      q: query?.q,
    });
    return requestJson<ListConceptsResponse>(url);
  },

  getConceptDetail(id: string): Promise<ConceptDetailResponse> {
    return requestJson<ConceptDetailResponse>(apiPathHelpers.conceptById(id));
  },

  getPendingConceptDetail(pendingKey: string): Promise<PendingConceptDetailResponse> {
    return requestJson<PendingConceptDetailResponse>(
      apiPathHelpers.conceptPendingByKey(pendingKey),
    );
  },

  /** Global floating ⌘K aggregate search (GET /api/search, FTS5 read model). */
  search(q: string, limit = 20, init?: RequestInit): Promise<SearchResponse> {
    const url = withQuery(API_PATHS.SEARCH, { q, limit: String(limit) });
    return requestJson<SearchResponse>(url, init);
  },

  /** FTS5 reverse wakeup suggestions of unlinked historical fragments (read-only). */
  wakeup(id: string, init?: RequestInit): Promise<ConceptWakeupResponse> {
    return requestJson<ConceptWakeupResponse>(apiPathHelpers.conceptWakeupById(id), init);
  },

  createConcept(
    payload: CreateConceptRequest,
  ): Promise<ConceptWriteResponse | ProposalQueuedResponse> {
    return requestJson<ConceptWriteResponse | ProposalQueuedResponse>(API_PATHS.CONCEPTS, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  confirmConcept(payload: ConfirmConceptRequest): Promise<ConceptWriteResponse> {
    return requestJson<ConceptWriteResponse>(API_PATHS.CONCEPTS_CONFIRM, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  rejectConcept(payload: RejectConceptRequest): Promise<RejectConceptResponse> {
    return requestJson<RejectConceptResponse>(API_PATHS.CONCEPTS_REJECT, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  /** POST /api/concepts/pending（v1.4 M14b：划词 1 击暂存 / 速收模式，仅写 SQLite）。 */
  stashPendingConcept(payload: StashPendingConceptRequest): Promise<StashPendingConceptResponse> {
    return requestJson<StashPendingConceptResponse>(API_PATHS.CONCEPTS_PENDING, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  /** POST /api/concepts/batch-confirm（v1.4 M14c：批量确认带完整草稿的待确认概念）。 */
  batchConfirmConcepts(payload: BatchPendingKeysRequest): Promise<BatchConfirmConceptsResponse> {
    return requestJson<BatchConfirmConceptsResponse>(API_PATHS.CONCEPTS_BATCH_CONFIRM, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  /** POST /api/concepts/batch-reject（v1.4 M14c：单次原子写 decisions.yaml 批量忽略）。 */
  batchRejectConcepts(payload: BatchPendingKeysRequest): Promise<BatchRejectConceptsResponse> {
    return requestJson<BatchRejectConceptsResponse>(API_PATHS.CONCEPTS_BATCH_REJECT, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  updateConcept(
    id: string,
    payload: UpdateConceptRequest,
  ): Promise<ConceptWriteResponse | ProposalQueuedResponse> {
    const safePayload: UpdateConceptRequest = {
      name: payload.name,
      ...(payload.type !== undefined ? { type: payload.type } : {}),
      ...(payload.aliases !== undefined ? { aliases: payload.aliases } : {}),
      summary: payload.summary,
      key_points: payload.key_points,
      ...(payload.tags !== undefined ? { tags: payload.tags } : {}),
      ...(payload.properties !== undefined ? { properties: payload.properties } : {}),
      ...(payload.append_evidence !== undefined
        ? { append_evidence: payload.append_evidence }
        : {}),
      ...(payload.remove_evidence !== undefined
        ? { remove_evidence: payload.remove_evidence }
        : {}),
      expected_file_sha256: payload.expected_file_sha256,
    };
    return requestJson<ConceptWriteResponse | ProposalQueuedResponse>(
      apiPathHelpers.conceptById(id),
      {
        method: "PATCH",
        body: JSON.stringify(safePayload),
      },
    );
  },

  createRelation(
    payload: CreateRelationRequest,
  ): Promise<CreateRelationResponse | ProposalQueuedResponse> {
    return requestJson<CreateRelationResponse | ProposalQueuedResponse>(API_PATHS.RELATIONS, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  deleteRelation(id: string): Promise<DeleteRelationResponse | ProposalQueuedResponse> {
    return requestJson<DeleteRelationResponse | ProposalQueuedResponse>(
      apiPathHelpers.relationById(id),
      {
        method: "DELETE",
      },
    );
  },

  /** GET /api/documents/tree — 文档源 → 目录 → .md 三层钻取树与同构汇总表。 */
  getDocumentsTree(query?: DocumentsTreeQuery): Promise<DocumentsTreeResponse> {
    const url = withQuery(API_PATHS.DOCUMENTS_TREE, {
      source_root: query?.source_root,
      dir_path: query?.dir_path,
      drifted_only: query?.drifted_only === true ? "true" : undefined,
      include_blacklisted: query?.include_blacklisted === true ? "true" : undefined,
      q: query?.q,
    });
    return requestJson<DocumentsTreeResponse>(url);
  },

  getDocumentDetail(id: string, options?: { ifMatch: string }): Promise<DocumentDetailResponse> {
    return requestJson<DocumentDetailResponse>(
      apiPathHelpers.documentById(id),
      options
        ? { cache: "no-store", headers: { "If-Match": JSON.stringify(options.ifMatch) } }
        : undefined,
    );
  },

  /** GET /api/settings — 治理配置总览（黑名单、监听开关）。 */
  getSettings(): Promise<GetSettingsResponse> {
    return requestJson<GetSettingsResponse>(API_PATHS.SETTINGS);
  },

  /** POST /api/settings/ignore-paths — 目录黑名单加入（VAL-06 校验失败 422 直出文案）。 */
  addIgnorePath(payload: AddIgnorePathRequest): Promise<IgnorePathsResponse> {
    return requestJson<IgnorePathsResponse>(API_PATHS.SETTINGS_IGNORE_PATHS, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  /** DELETE /api/settings/ignore-paths — 移出黑名单并自动重扫恢复。 */
  removeIgnorePath(payload: RemoveIgnorePathRequest): Promise<IgnorePathsResponse> {
    return requestJson<IgnorePathsResponse>(API_PATHS.SETTINGS_IGNORE_PATHS, {
      method: "DELETE",
      body: JSON.stringify(payload),
    });
  },

  /** PATCH /api/settings/watcher — 启停 chokidar 实时监听。 */
  updateWatcherEnabled(enabled: boolean): Promise<UpdateWatcherResponse> {
    return requestJson<UpdateWatcherResponse>(API_PATHS.SETTINGS_WATCHER, {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    });
  },

  // --- v1.3（ADR-073）：独立访问策略（ai_processing / mcp_exposure 正交解耦） ---

  /** GET /api/settings/access-policy — 生效态访问策略与旧库保守派生标记。 */
  getAccessPolicy(): Promise<GetAccessPolicyResponse> {
    return requestJson<GetAccessPolicyResponse>(API_PATHS.SETTINGS_ACCESS_POLICY);
  },

  /**
   * PATCH /api/settings/access-policy — 部分更新（提供的子块整块替换，未提供的保持不变）。
   * `AI_CONSENT_REQUIRED` 之外的策略改写唯一通道；错误信封（含 403 同名码）原样透传调用侧。
   */
  updateAccessPolicy(payload: UpdateAccessPolicyRequest): Promise<UpdateAccessPolicyResponse> {
    return requestJson<UpdateAccessPolicyResponse>(API_PATHS.SETTINGS_ACCESS_POLICY, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  acknowledgeDocument(id: string): Promise<AcknowledgeDocumentResponse> {
    return requestJson<AcknowledgeDocumentResponse>(apiPathHelpers.documentAcknowledge(id), {
      method: "POST",
    });
  },

  getGraph(query?: { center_id?: string; relation_type?: RelationType }): Promise<GraphResponse> {
    const url = withQuery(API_PATHS.GRAPH, {
      center_id: query?.center_id,
      relation_type: query?.relation_type,
    });
    return requestJson<GraphResponse>(url);
  },

  // --- v1.0 M8：生长型逻辑知识域 CRUD（契约 07 §2.1，VAL-07 归后端） ---

  listDomains(): Promise<ListDomainsResponse> {
    return requestJson<ListDomainsResponse>(API_PATHS.DOMAINS);
  },

  createDomain(payload: CreateDomainRequest): Promise<DomainWriteResponse> {
    return requestJson<DomainWriteResponse>(API_PATHS.DOMAINS, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  updateDomain(id: string, payload: UpdateDomainRequest): Promise<DomainWriteResponse> {
    return requestJson<DomainWriteResponse>(apiPathHelpers.domainById(id), {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  deleteDomain(id: string): Promise<DeleteDomainResponse> {
    return requestJson<DeleteDomainResponse>(apiPathHelpers.domainById(id), {
      method: "DELETE",
    });
  },

  // --- v1.0 M8：本机安全配置读写（`.cheeses/local-security.json`，0600 不入 Git） ---

  getSecuritySettings(): Promise<SecuritySettingsResponse> {
    return requestJson<SecuritySettingsResponse>(API_PATHS.SETTINGS_SECURITY);
  },

  updatePiiSettings(payload: UpdatePiiSettingsRequest): Promise<SecuritySettingsResponse> {
    return requestJson<SecuritySettingsResponse>(API_PATHS.SETTINGS_PII, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  createPiiItem(payload: CreatePiiItemRequest): Promise<SecuritySettingsResponse> {
    return requestJson<SecuritySettingsResponse>(API_PATHS.SETTINGS_PII_ITEMS, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  updatePiiItem(payload: UpdatePiiItemRequest): Promise<SecuritySettingsResponse> {
    return requestJson<SecuritySettingsResponse>(API_PATHS.SETTINGS_PII_ITEMS, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  deletePiiItem(payload: DeletePiiItemRequest): Promise<SecuritySettingsResponse> {
    return requestJson<SecuritySettingsResponse>(API_PATHS.SETTINGS_PII_ITEMS, {
      method: "DELETE",
      body: JSON.stringify(payload),
    });
  },

  /** 更新审计保留天数并立即清理过期日志（后端行为），回显完整安全配置。 */
  updateAuditRetention(payload: UpdateAuditRetentionRequest): Promise<SecuritySettingsResponse> {
    return requestJson<SecuritySettingsResponse>(API_PATHS.SETTINGS_AUDIT_RETENTION, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  // --- v1.0 M8：统一「运行与审计流水」（文件同步 + AI/PII/MCP 合一查询，不含正文） ---

  getAuditLogs(query?: Partial<AuditLogsQuery>): Promise<AuditLogsResponse> {
    const url = withQuery(API_PATHS.AUDIT_LOGS, {
      limit: query?.limit !== undefined ? String(query.limit) : undefined,
      category: query?.category && query.category !== "all" ? query.category : undefined,
    });
    return requestJson<AuditLogsResponse>(url);
  },
};
