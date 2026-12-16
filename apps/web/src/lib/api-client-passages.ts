import {
  API_PATHS,
  type DocumentReferencesDirection,
  type DocumentReferencesResponse,
  type PassageContextQuery,
  type PassageContextResponse,
  type PassageFollowupsResponse,
  type PassageSearchQuery,
  type PassageSearchResponse,
  type ProblemFilesResponse,
  type SearchResponse,
  apiPathHelpers,
} from "@cheeses/shared";
import { requestJson, withQuery } from "./api-client-core";

function passageContextPath(passageId: string): string {
  return API_PATHS.PASSAGE_CONTEXT.replace(":id", encodeURIComponent(passageId));
}

function passageFollowupsPath(passageId: string): string {
  return API_PATHS.PASSAGE_FOLLOWUPS.replace(":id", encodeURIComponent(passageId));
}

/**
 * v3.6 原段取材、共同线索相关记录与问题文件只读 API 客户端（D22 修订）。
 */
export const passagesApiClient = {
  /** GET /api/passages/search — 多段取材检索（支持游标分页与教程优先切换）。 */
  searchPassages(
    query: PassageSearchQuery,
    options?: { signal?: AbortSignal },
  ): Promise<PassageSearchResponse> {
    const url = withQuery(API_PATHS.PASSAGES_SEARCH, {
      q: query.q,
      limit: query.limit !== undefined ? String(query.limit) : undefined,
      cursor: query.cursor,
      tutorial_mode: query.tutorial_mode ? "true" : undefined,
      project_scope: query.project_scope,
      dir_prefix: query.dir_prefix,
      passage_kind: query.passage_kind,
    });
    return requestJson<PassageSearchResponse>(url, { signal: options?.signal });
  },

  /** GET /api/passages/:id/context — 按需展开目标原段前后上下文。 */
  getPassageContext(
    passageId: string,
    query?: Partial<PassageContextQuery>,
    options?: { signal?: AbortSignal },
  ): Promise<PassageContextResponse> {
    const url = withQuery(passageContextPath(passageId), {
      before: query?.before !== undefined ? String(query.before) : undefined,
      after: query?.after !== undefined ? String(query.after) : undefined,
    });
    return requestJson<PassageContextResponse>(url, { signal: options?.signal });
  },

  /** GET /api/passages/:id/followups — 按共同线索跨篇聚合相关原段记录。 */
  getPassageFollowups(
    passageId: string,
    options?: { signal?: AbortSignal },
  ): Promise<PassageFollowupsResponse> {
    return requestJson<PassageFollowupsResponse>(passageFollowupsPath(passageId), {
      signal: options?.signal,
    });
  },

  /** GET /api/passages/problem-files — 按文件汇总收录失败与敏感信息。 */
  listProblemFiles(options?: { signal?: AbortSignal }): Promise<ProblemFilesResponse> {
    return requestJson<ProblemFilesResponse>(API_PATHS.PASSAGES_PROBLEM_FILES, {
      signal: options?.signal,
    });
  },

  /** GET /api/search — 工作台按类别（全部/文档/概念）分页续读。 */
  searchScoped(
    query: {
      q: string;
      scope?: "all" | "documents" | "concepts";
      limit?: number;
      cursor?: string;
    },
    options?: { signal?: AbortSignal },
  ): Promise<SearchResponse> {
    const url = withQuery(API_PATHS.SEARCH, {
      q: query.q,
      scope: query.scope,
      limit: query.limit !== undefined ? String(query.limit) : undefined,
      cursor: query.cursor,
    });
    return requestJson<SearchResponse>(url, { signal: options?.signal });
  },

  /** GET /api/documents/:id/references — 按方向（本文引用/反向引用）分页读取自然引用。 */
  getDocumentReferences(
    documentId: string,
    query: {
      direction: DocumentReferencesDirection;
      limit?: number;
      cursor?: string;
    },
    options?: { signal?: AbortSignal },
  ): Promise<DocumentReferencesResponse> {
    const url = withQuery(apiPathHelpers.documentReferences(documentId), {
      direction: query.direction,
      limit: query.limit !== undefined ? String(query.limit) : undefined,
      cursor: query.cursor,
    });
    return requestJson<DocumentReferencesResponse>(url, { signal: options?.signal });
  },
};
