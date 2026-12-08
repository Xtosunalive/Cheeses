import {
  API_PATHS,
  type AiStatusResponse,
  type ClusterAcceptRequest,
  type ClusterAcceptResponse,
  type ClusterSplitResponse,
  type ConceptWriteResponse,
  type DiscoveryJobResponse,
  type DiscoveryRunRequest,
  type DiscoveryRunResponse,
  type LatestDiscoveryJobResponse,
  type ListPendingRelationsResponse,
  type PendingRelationConfirmRequest,
  type PendingRelationConfirmResponse,
  type PendingRelationRejectResponse,
  type ProposalQueuedResponse,
  type StartDiscoveryJobRequest,
  type TestAiModelRequest,
  type TestAiModelResponse,
  type UpdateAiModelsRequest,
  type UpdateAiModelsResponse,
  type UpdateAiPreferencesRequest,
  type UpdateAiPreferencesResponse,
  type WikiApplyRequest,
  type WikiDraftDiscardResponse,
  type WikiDraftRequest,
  type WikiDraftResponse,
  apiPathHelpers,
} from "@cheeses/shared";
import { requestJson } from "./api-client-core";

/**
 * AI 域 API 方法分组（api-client.ts 拆分；v1.0 M8 模型连通 / M9 按需发现与综述，契约 07 §2.2）：
 * 由 api-client.ts 以展开形式并入 apiClient 字面量，调用方仍统一走 `apiClient.<方法名>`，
 * 全部仅读派生层或按双指纹 CAS 写派生层，绝不直接改写用户原始 .md。
 */
export const aiApiClient = {
  getAiStatus(): Promise<AiStatusResponse> {
    return requestJson<AiStatusResponse>(API_PATHS.AI_STATUS);
  },

  testAiModel(payload: TestAiModelRequest): Promise<TestAiModelResponse> {
    return requestJson<TestAiModelResponse>(API_PATHS.AI_MODELS_TEST, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  runAiDiscovery(payload: DiscoveryRunRequest): Promise<DiscoveryRunResponse> {
    return requestJson<DiscoveryRunResponse>(API_PATHS.AI_DISCOVERY_RUN, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  /** POST /api/ai/discovery/jobs（v3.0 M22 / VAL-16）：启动单飞异步批量 AI 发现作业。 */
  startDiscoveryJob(payload: StartDiscoveryJobRequest): Promise<DiscoveryJobResponse> {
    return requestJson<DiscoveryJobResponse>(API_PATHS.AI_DISCOVERY_JOBS, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  /** GET /api/ai/discovery/jobs（v3.0 M22）：查询当前运行中或最近一次异步发现作业。 */
  getLatestDiscoveryJob(): Promise<LatestDiscoveryJobResponse> {
    return requestJson<LatestDiscoveryJobResponse>(API_PATHS.AI_DISCOVERY_JOBS);
  },

  /** GET /api/ai/discovery/jobs/:job_id（v3.0 M22）：按作业 ID 只读轮询进度。 */
  getDiscoveryJob(jobId: string): Promise<DiscoveryJobResponse> {
    return requestJson<DiscoveryJobResponse>(apiPathHelpers.aiDiscoveryJobById(jobId));
  },

  draftWiki(payload: WikiDraftRequest): Promise<WikiDraftResponse> {
    return requestJson<WikiDraftResponse>(API_PATHS.AI_WIKI_DRAFT, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  discardWikiDraft(conceptId: string): Promise<WikiDraftDiscardResponse> {
    return requestJson<WikiDraftDiscardResponse>(apiPathHelpers.aiWikiDraftByConcept(conceptId), {
      method: "DELETE",
    });
  },

  applyWikiDraft(
    conceptId: string,
    payload: WikiApplyRequest,
  ): Promise<ConceptWriteResponse | ProposalQueuedResponse> {
    return requestJson<ConceptWriteResponse | ProposalQueuedResponse>(
      apiPathHelpers.conceptWikiApply(conceptId),
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  },

  acceptCluster(
    clusterId: string,
    payload: ClusterAcceptRequest,
  ): Promise<ClusterAcceptResponse | ProposalQueuedResponse> {
    return requestJson<ClusterAcceptResponse | ProposalQueuedResponse>(
      apiPathHelpers.clusterAccept(clusterId),
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  },

  splitCluster(clusterId: string): Promise<ClusterSplitResponse> {
    return requestJson<ClusterSplitResponse>(apiPathHelpers.clusterSplit(clusterId), {
      method: "POST",
    });
  },

  /** GET /api/relations/pending（v1.4 ADR-087：概念库集中待确认候选关系列表）。 */
  listPendingRelations(): Promise<ListPendingRelationsResponse> {
    return requestJson<ListPendingRelationsResponse>(API_PATHS.RELATIONS_PENDING);
  },

  confirmPendingRelation(
    pendingRelId: string,
    payload: PendingRelationConfirmRequest,
  ): Promise<PendingRelationConfirmResponse | ProposalQueuedResponse> {
    return requestJson<PendingRelationConfirmResponse | ProposalQueuedResponse>(
      apiPathHelpers.relationPendingConfirm(pendingRelId),
      { method: "POST", body: JSON.stringify(payload) },
    );
  },

  rejectPendingRelation(
    pendingRelId: string,
  ): Promise<PendingRelationRejectResponse | ProposalQueuedResponse> {
    return requestJson<PendingRelationRejectResponse | ProposalQueuedResponse>(
      apiPathHelpers.relationPendingReject(pendingRelId),
      { method: "POST" },
    );
  },

  /** PATCH /api/settings/ai-preferences（M9：策略开关与自定义系统提示词，原子落盘）。 */
  updateAiPreferences(payload: UpdateAiPreferencesRequest): Promise<UpdateAiPreferencesResponse> {
    return requestJson<UpdateAiPreferencesResponse>(API_PATHS.SETTINGS_AI_PREFERENCES, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  /** PATCH /api/settings/ai-models（ADR-058：页面配置模型，原子写入 0600 local-security.json）。 */
  updateAiModels(payload: UpdateAiModelsRequest): Promise<UpdateAiModelsResponse> {
    return requestJson<UpdateAiModelsResponse>(API_PATHS.SETTINGS_AI_MODELS, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },
};
