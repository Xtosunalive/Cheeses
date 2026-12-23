import {
  CheesesError,
  type Concept,
  type DiscoveryRunRequest,
  type DiscoveryRunResponse,
  isCertifiedValidConcept,
} from "@cheeses/shared";
import type { LocalSecurityManager } from "../../core/local-security.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { DiscoveryRunAuditLog, type DiscoveryRunAuditor } from "./discovery-audit.js";
import type { DiscoveryLlmCaller } from "./discovery-llm-call.js";
import {
  type DiscoveryHistorySupplementRef,
  type DiscoveryHistorySupplementService,
  type RunTotals,
  buildDiscoveryResponse,
  emptyRunTotals,
  finishDiscoveryRun,
} from "./discovery-run-types.js";
import { finalizeDiscoveryWithClusteringStage } from "./discovery-stage-cluster.js";
import { executeDiscoveryPlansStage } from "./discovery-stage-execute.js";
import { buildDiscoveryChunkPlansStage } from "./discovery-stage-plan.js";
import { resolveDiscoveryScopeStage } from "./discovery-stage-scope.js";
import {
  buildDiscoveryIdempotencyKey,
  resolveDiscoveryWatermarkStage,
} from "./discovery-stage-watermarks.js";
import { callChatCompletion } from "./llm-client.js";
import { resolveEffectiveModelConfig } from "./model-config.js";
import type { PiiGuard } from "./pii-guard.js";

/**
 * 两阶段按需增量 LLM 发现管线（ADR-052 / ADR-058 / v1.3 ADR-073）：
 * 仅保留单飞保护与 5 阶段编排，全部提案仅落 `.cheeses/index.sqlite` 绝不触真身。
 */
export type { DiscoveryLlmCaller };

export interface DiscoveryPipelineDeps {
  readonly store: ReadModelStore;
  readonly piiGuard: PiiGuard;
  readonly security?: LocalSecurityManager;
  readonly callLlm?: DiscoveryLlmCaller;
  /** 跨篇归并独立调用口（测试替身缝）；缺省回落 callLlm。 */
  readonly clusteringLlm?: DiscoveryLlmCaller;
  /**
   * v3.7 W5（UI-R9-03）：内置发现历史补料服务（组合根经 documents 域装配注入；
   * 直接与后台作业共用同一实现）。缺省零补料，既有行为零变化。
   */
  readonly historySupplement?: DiscoveryHistorySupplementService;
}

export class DiscoveryPipeline {
  private readonly store: ReadModelStore;
  private readonly piiGuard: PiiGuard;
  private readonly security: LocalSecurityManager | undefined;
  private readonly callLlm: DiscoveryLlmCaller;
  private readonly clusteringLlm: DiscoveryLlmCaller;
  private readonly auditor: DiscoveryRunAuditor;
  private currentRunId: string | null = null;
  /** v3.7 W5：历史补料服务（组合根注入；缺省零补料）。 */
  private historySupplement: DiscoveryHistorySupplementService | null;
  /** P1 #3（复核修订）：与 `DiscoveryJobRunner` 共享的单飞互斥锁（回调由组合根注入）。 */
  private assertNoActiveExternalJob: (() => void) | null = null;

  constructor(deps: DiscoveryPipelineDeps) {
    this.store = deps.store;
    this.piiGuard = deps.piiGuard;
    this.security = deps.security;
    this.callLlm = deps.callLlm ?? callChatCompletion;
    this.clusteringLlm = deps.clusteringLlm ?? this.callLlm;
    this.historySupplement = deps.historySupplement ?? null;
    this.auditor = new DiscoveryRunAuditLog(deps.store);
  }

  /** 组合根注入历史补料服务（documents 域实现；传 null 即停用补料）。 */
  setHistorySupplementProvider(provider: DiscoveryHistorySupplementService | null): void {
    this.historySupplement = provider;
  }

  /** 组合根注入共享单飞锁探针：异步批量作业运行中时抛 `409 DISCOVERY_JOB_ACTIVE`。 */
  setSharedSingleFlightProbe(probe: (() => void) | null): void {
    this.assertNoActiveExternalJob = probe;
  }

  /** P1 #3：共享单飞探针——同步单篇发现运行中时抛 409 DISCOVERY_JOB_ACTIVE。 */
  assertNoSyncRun(): void {
    if (this.currentRunId) {
      throw new CheesesError(
        409,
        "DISCOVERY_JOB_ACTIVE",
        "已有一次 AI 发现正在运行，请等待其完成后再触发。",
        {
          details: [{ field: "job_id", job_id: this.currentRunId, message: this.currentRunId }],
        },
      );
    }
  }

  /** 组合根注入审计保留天数读取器（读取失败不阻断主流程）。 */
  setAuditRetentionResolver(resolver: (() => number) | null): void {
    this.auditor.setRetentionResolver(resolver);
  }

  /** W5：逐次重查并返回最新脱敏出站块；无服务即 null（携带补料的调用终止）。 */
  private historyRecheck = async (
    supplement: DiscoveryHistorySupplementRef,
  ): Promise<DiscoveryHistorySupplementRef | null> =>
    (await this.historySupplement?.recheck(supplement)) ?? null;

  /** 按需触发两阶段发现（路由入口）。全部提案仅落派生层。 */
  async runDiscovery(input: DiscoveryRunRequest): Promise<DiscoveryRunResponse> {
    this.assertNoSyncRun();
    // P1 #3（复核修订）：同步单篇与异步批量共享单飞保护，批量运行中绝不并发打模型
    this.assertNoActiveExternalJob?.();
    const { slot, apiKey } = resolveEffectiveModelConfig(
      "discovery",
      this.security?.getAiModelsConfig(),
    );
    if (!slot.enabled) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "尚未配置发现模型，请先在「设置 → 模型」完成配置后再运行语义编译。",
        {
          details: [{ field: "CHEESES_AI_DISCOVERY_BASE_URL", message: "发现模型未配置" }],
          remediation: "请前往「设置 → 模型」填写接口地址、模型名称与 API Key 并测试连通。",
        },
      );
    }

    // 1. 范围解析 + 统一策略裁决
    const { egress, documents } = resolveDiscoveryScopeStage({
      store: this.store,
      auditor: this.auditor,
      request: input,
      slotBaseUrl: slot.base_url,
    });

    // 2. 多态增量水位
    const { piiPolicyHash, modelFingerprint, processedHashes, candidates } =
      resolveDiscoveryWatermarkStage({
        store: this.store,
        security: this.security,
        slot,
        documents,
        force: input.force === true,
        historyWatermarkFor: this.historySupplement?.historyWatermarkFor,
      });

    const runId = crypto.randomUUID();
    this.currentRunId = runId;
    this.store.insertAiRun({
      run_id: runId,
      idempotency_key: buildDiscoveryIdempotencyKey(input.scope, candidates),
      task_type: "discovery",
      status: "running",
      scope_doc_ids: documents.map((doc) => doc.document.id),
      doc_hashes: {},
      pii_redacted_count: 0,
      pii_skipped_count: 0,
      filtered_hallucination_count: 0,
      error_message: null,
      started_at: new Date().toISOString(),
      finished_at: null,
    });

    const totals: RunTotals = emptyRunTotals();
    if (candidates.length === 0) {
      finishDiscoveryRun(
        this.store,
        runId,
        "completed",
        totals,
        documents.map((doc) => doc.document.id),
        { ...processedHashes },
      );
      this.currentRunId = null;
      return buildDiscoveryResponse(runId, "completed", totals);
    }

    const ontology = this.store.getOntology();
    const decisions = this.store.getDecisions();
    const certified = this.listCertifiedConcepts();
    const relationTypeLines = ontology.relation_types.map(
      (def) => `- ${def.key}（${def.display_name}）`,
    );

    // 3. 逐篇出域计划（含 W5 历史补料资格判定——计划期即本轮开始前快照）
    const { plans, skippedPlanHashes } = await buildDiscoveryChunkPlansStage({
      store: this.store,
      security: this.security,
      piiGuard: this.piiGuard,
      auditor: this.auditor,
      candidates,
      certified,
      slotBaseUrl: slot.base_url,
      egress,
      piiPolicyHash,
      totals,
      historySupplement: this.historySupplement?.resolve,
      historyWatermarkFor: this.historySupplement?.historyWatermarkFor,
    });

    // 4. 并发 2 执行块级调用 + 块缓存复用 + VAL-08 校验门 + 派生层落库
    let execResult: Awaited<ReturnType<typeof executeDiscoveryPlansStage>>;
    try {
      execResult = await executeDiscoveryPlansStage({
        store: this.store,
        piiGuard: this.piiGuard,
        auditor: this.auditor,
        callLlm: this.callLlm,
        runId,
        request: input,
        documents,
        plans,
        processedHashes,
        totals,
        slot,
        apiKey,
        ontology,
        decisions,
        certified,
        relationTypeLines,
        modelFingerprint,
        historyRecheck: this.historyRecheck,
      });
    } catch (err) {
      this.currentRunId = null;
      throw err;
    }

    // 5. 跨篇同义归并 + 终态收口
    const response = await finalizeDiscoveryWithClusteringStage({
      store: this.store,
      security: this.security,
      piiGuard: this.piiGuard,
      auditor: this.auditor,
      clusteringLlm: this.clusteringLlm,
      runId,
      request: input,
      documents,
      plans,
      ontology,
      certified,
      totals,
      processedHashes,
      skippedPlanHashes,
      succeededPlanHashes: execResult.succeededPlanHashes,
      truncatedPlanHashes: execResult.truncatedPlanHashes,
      succeededPlansCount: execResult.succeededPlansCount,
    });
    this.currentRunId = null;
    return response;
  }

  private listCertifiedConcepts(): Concept[] {
    return [...this.store.conceptsById.values()]
      .filter((rec) => isCertifiedValidConcept(rec.concept))
      .map((rec) => rec.concept);
  }
}
