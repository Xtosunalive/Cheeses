import {
  API_PATHS,
  type AcknowledgeDocumentResponse,
  ApiErrorEnvelopeSchema,
  type ConceptDetailResponse,
  type ConceptWakeupResponse,
  type ConceptWriteResponse,
  type ConfirmConceptRequest,
  type CreateConceptRequest,
  type CreateRelationRequest,
  type CreateRelationResponse,
  type DeleteRelationResponse,
  type DocumentDetailResponse,
  type ErrorCode,
  type ErrorDetail,
  type GraphResponse,
  type ListConceptsQuery,
  type ListConceptsResponse,
  type ListDocumentsResponse,
  type PendingConceptDetailResponse,
  type RebuildIndexResponse,
  type RegisterDocumentRequest,
  type RegisterDocumentResponse,
  type RejectConceptRequest,
  type RejectConceptResponse,
  type RelationType,
  type ScanLibraryResponse,
  type SearchResponse,
  type SystemStatusResponse,
  type UpdateConceptRequest,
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

  listDocuments(query?: { drifted_only?: boolean; q?: string }): Promise<ListDocumentsResponse> {
    const url = withQuery(API_PATHS.DOCUMENTS, {
      drifted_only: query?.drifted_only ? "true" : undefined,
      q: query?.q,
    });
    return requestJson<ListDocumentsResponse>(url);
  },

  getDocumentDetail(id: string): Promise<DocumentDetailResponse> {
    return requestJson<DocumentDetailResponse>(apiPathHelpers.documentById(id));
  },

  registerDocument(payload: RegisterDocumentRequest): Promise<RegisterDocumentResponse> {
    return requestJson<RegisterDocumentResponse>(API_PATHS.DOCUMENTS_REGISTER, {
      method: "POST",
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
};
