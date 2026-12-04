import {
  API_PATHS,
  type AcknowledgeDocumentResponse,
  type AddIgnorePathRequest,
  type AiStatusResponse,
  ApiErrorEnvelopeSchema,
  type AuditLogsQuery,
  type AuditLogsResponse,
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
  type ErrorCode,
  type ErrorDetail,
  type GetSettingsResponse,
  type GraphResponse,
  type IgnorePathsResponse,
  type ListConceptsQuery,
  type ListConceptsResponse,
  type ListDomainsResponse,
  type PendingConceptDetailResponse,
  type RebuildIndexResponse,
  type RejectConceptRequest,
  type RejectConceptResponse,
  type RelationType,
  type RemoveIgnorePathRequest,
  type ScanLibraryResponse,
  type SearchResponse,
  type SecuritySettingsResponse,
  type SystemStatusResponse,
  type TestAiModelRequest,
  type TestAiModelResponse,
  type UpdateAuditRetentionRequest,
  type UpdateConceptRequest,
  type UpdateDomainRequest,
  type UpdatePiiItemRequest,
  type UpdatePiiSettingsRequest,
  type UpdateWatcherResponse,
  apiPathHelpers,
} from "@cheeses/shared";

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: ErrorCode | "NETWORK_ERROR";
  readonly details?: ErrorDetail[];
  readonly remediation?: string;

  constructor(
    status: number,
    code: ErrorCode | "NETWORK_ERROR",
    message: string,
    options?: {
      details?: ErrorDetail[];
      remediation?: string;
    },
  ) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.details = options?.details;
    this.remediation = options?.remediation;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new ApiClientError(0, "NETWORK_ERROR", "无法连接本地服务，请确认服务正在运行后重试。", {
      remediation: "检查本地服务状态后点击重试。",
    });
  }

  let payload: unknown = null;
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const parsed = ApiErrorEnvelopeSchema.safeParse(payload);
    if (parsed.success) {
      throw new ApiClientError(response.status, parsed.data.error.code, parsed.data.error.message, {
        details: parsed.data.error.details,
        remediation: parsed.data.error.remediation,
      });
    }
    throw new ApiClientError(
      response.status,
      "INTERNAL_ERROR",
      `请求失败（状态码 ${response.status}）`,
    );
  }

  return payload as T;
}

function withQuery(path: string, params: Record<string, string | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") {
      search.set(key, String(value));
    }
  }
  const qs = search.toString();
  return qs ? `${path}?${qs}` : path;
}

export const apiClient = {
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
      group_by: query?.group_by && query.group_by !== "flat" ? query.group_by : undefined,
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

  createConcept(payload: CreateConceptRequest): Promise<ConceptWriteResponse> {
    return requestJson<ConceptWriteResponse>(API_PATHS.CONCEPTS, {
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

  updateConcept(id: string, payload: UpdateConceptRequest): Promise<ConceptWriteResponse> {
    const safePayload: UpdateConceptRequest = {
      name: payload.name,
      ...(payload.aliases !== undefined ? { aliases: payload.aliases } : {}),
      summary: payload.summary,
      key_points: payload.key_points,
      ...(payload.tags !== undefined ? { tags: payload.tags } : {}),
      ...(payload.properties !== undefined ? { properties: payload.properties } : {}),
      ...(payload.append_evidence !== undefined
        ? { append_evidence: payload.append_evidence }
        : {}),
      expected_file_sha256: payload.expected_file_sha256,
    };
    return requestJson<ConceptWriteResponse>(apiPathHelpers.conceptById(id), {
      method: "PATCH",
      body: JSON.stringify(safePayload),
    });
  },

  createRelation(payload: CreateRelationRequest): Promise<CreateRelationResponse> {
    return requestJson<CreateRelationResponse>(API_PATHS.RELATIONS, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  deleteRelation(id: string): Promise<DeleteRelationResponse> {
    return requestJson<DeleteRelationResponse>(apiPathHelpers.relationById(id), {
      method: "DELETE",
    });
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

  getDocumentDetail(id: string): Promise<DocumentDetailResponse> {
    return requestJson<DocumentDetailResponse>(apiPathHelpers.documentById(id));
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

  // --- v1.0 M8：AI 引擎状态 / 模型连通测试（契约 07 §2.2，0 明文密钥） ---

  getAiStatus(): Promise<AiStatusResponse> {
    return requestJson<AiStatusResponse>(API_PATHS.AI_STATUS);
  },

  testAiModel(payload: TestAiModelRequest): Promise<TestAiModelResponse> {
    return requestJson<TestAiModelResponse>(API_PATHS.AI_MODELS_TEST, {
      method: "POST",
      body: JSON.stringify(payload),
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
