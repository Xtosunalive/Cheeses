import {
  API_PATHS,
  type CreatePassageLinkRequest,
  type CreatePassageLinkResponse,
  type DeletePassageLinkResponse,
  type PassageContextQuery,
  type PassageContextResponse,
  type PassageFollowupsResponse,
  type PassageSearchQuery,
  type PassageSearchResponse,
  type ProblemFilesResponse,
  type RebindPassageLinkRequest,
  type RebindPassageLinkResponse,
} from "@cheeses/shared";
import { requestJson, withQuery } from "./api-client-core";

function passageContextPath(passageId: string): string {
  return API_PATHS.PASSAGE_CONTEXT.replace(":id", encodeURIComponent(passageId));
}

function passageFollowupsPath(passageId: string): string {
  return API_PATHS.PASSAGE_FOLLOWUPS.replace(":id", encodeURIComponent(passageId));
}

function passageLinkByIdPath(linkId: string): string {
  return API_PATHS.PASSAGE_LINK_BY_ID.replace(":id", encodeURIComponent(linkId));
}

function passageLinkRebindPath(linkId: string): string {
  return API_PATHS.PASSAGE_LINK_REBIND.replace(":id", encodeURIComponent(linkId));
}

/**
 * v3.6 原段取材、自愿关联轻写与问题文件聚合 API 客户端。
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

  /** GET /api/passages/:id/followups — 按锚点跨篇聚合后续原段候选。 */
  getPassageFollowups(
    passageId: string,
    options?: { signal?: AbortSignal },
  ): Promise<PassageFollowupsResponse> {
    return requestJson<PassageFollowupsResponse>(passageFollowupsPath(passageId), {
      signal: options?.signal,
    });
  },

  /** POST /api/passages/links — 新建自愿关联（更正 / 后续 / 同事件）。 */
  createPassageLink(payload: CreatePassageLinkRequest): Promise<CreatePassageLinkResponse> {
    return requestJson<CreatePassageLinkResponse>(API_PATHS.PASSAGE_LINKS, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  /** DELETE /api/passages/links/:id — 撤销自愿关联。 */
  deletePassageLink(linkId: string): Promise<DeletePassageLinkResponse> {
    return requestJson<DeletePassageLinkResponse>(passageLinkByIdPath(linkId), {
      method: "DELETE",
    });
  },

  /** PATCH /api/passages/links/:id/rebind — 失配原段人工重指认。 */
  rebindPassageLink(
    linkId: string,
    payload: RebindPassageLinkRequest,
  ): Promise<RebindPassageLinkResponse> {
    return requestJson<RebindPassageLinkResponse>(passageLinkRebindPath(linkId), {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  /** GET /api/passages/problem-files — 按文件汇总收录失败、PII 与失配待核。 */
  listProblemFiles(options?: { signal?: AbortSignal }): Promise<ProblemFilesResponse> {
    return requestJson<ProblemFilesResponse>(API_PATHS.PASSAGES_PROBLEM_FILES, {
      signal: options?.signal,
    });
  },
};
