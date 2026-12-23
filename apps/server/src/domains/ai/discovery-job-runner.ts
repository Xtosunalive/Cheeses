import crypto from "node:crypto";
import {
  CheesesError,
  type Concept,
  type DiscoveryJob,
  type DiscoveryJobDocError,
  type StartDiscoveryJobRequest,
  isCertifiedValidConcept,
} from "@cheeses/shared";
import type { LocalSecurityManager } from "../../core/local-security.js";
import { classifyEgress } from "../../core/policy.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { DiscoveryRunAuditLog, type DiscoveryRunAuditor } from "./discovery-audit.js";
import { computeDiscoveryPromptVer, summarizeDocFailureReason } from "./discovery-chunk-cache.js";
import { runCrossDocSynonymClustering } from "./discovery-clustering.js";
import {
  type FinalizeJobArgs,
  buildCandidateDocumentPlans,
  createInitialDiscoveryJob,
  finalizeDiscoveryJob,
  runDiscoveryPlansConcurrent,
} from "./discovery-job-worker.js";
import type { DiscoveryLlmCaller } from "./discovery-llm-call.js";
import {
  type DiscoveryHistorySupplementRef,
  type DiscoveryHistorySupplementService,
  type RunTotals,
  emptyRunTotals,
  resolveAuthorizedScopeDocuments,
} from "./discovery-run-types.js";
import { callChatCompletion } from "./llm-client.js";
import { resolveEffectiveModelConfig } from "./model-config.js";
import type { PiiGuard } from "./pii-guard.js";
import {
  computeDiscoveryModelFingerprint,
  computePiiPolicyHash,
  isDiscoveryRunCandidate,
} from "./watermark.js";

/**
 * v3.0 M22 单飞异步批量发现作业执行器（VAL-16 / EC-21~22）：单飞硬锁；块级并发 2、
 * 瞬时故障重试 ≤2、块缓存命中跳过 LLM；终态回写 ai_runs，禁止双表竞争真值。
 */

export interface DiscoveryJobRunnerDeps {
  readonly store: ReadModelStore;
  readonly piiGuard: PiiGuard;
  readonly security?: LocalSecurityManager;
  readonly callLlm?: DiscoveryLlmCaller;
  readonly clusteringLlm?: DiscoveryLlmCaller;
  readonly retryDelayMs?: number;
  /** v3.7 W5：历史补料服务（与直接管线共用同一组合根实例；缺省零补料）。 */
  readonly historySupplement?: DiscoveryHistorySupplementService;
}
/** 水位基线：最新终态运行的 doc_hashes（与直接管线同口径）。 */
function resolveBaselineWatermarks(store: ReadModelStore): Readonly<Record<string, string>> {
  const latest = store.getLatestAiRun();
  return latest && latest.status !== "running"
    ? latest.doc_hashes
    : (store.getLatestCompletedRun("discovery")?.doc_hashes ?? {});
}

export class DiscoveryJobRunner {
  private readonly store: ReadModelStore;
  private readonly piiGuard: PiiGuard;
  private readonly security: LocalSecurityManager | undefined;
  private readonly callLlm: DiscoveryLlmCaller;
  private readonly clusteringLlm: DiscoveryLlmCaller;
  private readonly auditor: DiscoveryRunAuditor;
  private readonly retryDelayMs: number;
  private historySupplement: DiscoveryHistorySupplementService | null;
  private activeJobId: string | null = null;
  private readonly runningPromises = new Map<string, Promise<DiscoveryJob>>();
  /** P1 #3（复核修订）：同步管线运行中探针（组合根注入，运行中抛 409 DISCOVERY_JOB_ACTIVE）。 */
  private sharedSyncRunProbe: (() => void) | null = null;

  constructor(deps: DiscoveryJobRunnerDeps) {
    this.store = deps.store;
    this.piiGuard = deps.piiGuard;
    this.security = deps.security;
    this.callLlm = deps.callLlm ?? callChatCompletion;
    this.clusteringLlm = deps.clusteringLlm ?? this.callLlm;
    this.auditor = new DiscoveryRunAuditLog(deps.store);
    this.retryDelayMs = deps.retryDelayMs ?? 150;
    this.historySupplement = deps.historySupplement ?? null;
  }

  /** 组合根注入历史补料服务（documents 域实现；传 null 即停用补料）。 */
  setHistorySupplementProvider(provider: DiscoveryHistorySupplementService | null): void {
    this.historySupplement = provider;
  }
  setAuditRetentionResolver(resolver: (() => number) | null): void {
    this.auditor.setRetentionResolver(resolver);
  }

  /** 组合根注入共享单飞锁探针：同步单篇发现运行中时抛 `409 DISCOVERY_JOB_ACTIVE`。 */
  setSharedSyncRunProbe(probe: (() => void) | null): void {
    this.sharedSyncRunProbe = probe;
  }

  getJob(jobId: string): DiscoveryJob | null {
    return this.store.discoveryJobs?.getJob(jobId) ?? null;
  }

  /**
   * P0 #1（`ADR-103` 复核修订）：解析失败明细所属文档的作者用户 ID（供路由层按
   * `canActorSeeAuthor` 裁剪他人私有目录的相对路径与文档 ID）。
   */
  getDocErrorAuthorUserId(documentId: string): string | null | undefined {
    return this.store.getDocumentById(documentId)?.document.author_user_id ?? null;
  }

  getLatestJob(): DiscoveryJob | null {
    return (
      this.store.discoveryJobs?.getActiveJob() ?? this.store.discoveryJobs?.getLatestJob() ?? null
    );
  }

  async waitForJob(jobId: string): Promise<DiscoveryJob | null> {
    const promise = this.runningPromises.get(jobId);
    return promise ? promise : this.getJob(jobId);
  }

  /** P1 #3：共享单飞探针——存在运行中异步批量作业时抛 409 DISCOVERY_JOB_ACTIVE。 */
  assertNoActiveJob(): void {
    const activeId = this.activeJobId ?? this.store.discoveryJobs?.getActiveJob()?.job_id ?? null;
    if (activeId) {
      throw new CheesesError(
        409,
        "DISCOVERY_JOB_ACTIVE",
        "已有一次批量 AI 发现正在运行，请等待当前任务完成后再试。",
        { details: [{ field: "job_id", job_id: activeId, message: activeId }] },
      );
    }
  }

  startJob(
    input: StartDiscoveryJobRequest,
    options?: { readonly onTerminal?: (job: DiscoveryJob) => void },
  ): DiscoveryJob {
    this.assertNoActiveJob();
    // P1 #3（复核修订）：异步批量与同步单篇共享单飞保护，同步管线运行中绝不另起批量作业
    this.sharedSyncRunProbe?.();

    const { slot, apiKey } = resolveEffectiveModelConfig(
      "discovery",
      this.security?.getAiModelsConfig(),
    );
    if (!slot.enabled) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "尚未配置发现模型，请先在「设置 → 模型」完成配置后再运行 AI 发现。",
        {
          details: [{ field: "CHEESES_AI_DISCOVERY_BASE_URL", message: "发现模型未配置" }],
          remediation: "请前往「设置 → 模型」填写接口地址、模型名称与 API Key 并测试连通。",
        },
      );
    }

    const egress = classifyEgress(slot.base_url);
    const { documents, consentedDocIds } = resolveAuthorizedScopeDocuments(this.store, input, {
      egress,
    });
    if (consentedDocIds.length > 0) {
      this.auditor.appendConsentAudit(consentedDocIds, egress);
    }

    const piiPolicyHash = this.security ? computePiiPolicyHash(this.security.getPiiConfig()) : "";
    const modelFingerprint = computeDiscoveryModelFingerprint(slot);
    const processedHashes = input.force ? {} : resolveBaselineWatermarks(this.store);
    // 单篇任务沿用「显式指定即处理」；增量任务走共享候选判定（历史资格指纹一致即复用缓存）。
    const candidates = documents.filter(
      (doc) =>
        input.scope === "document" ||
        isDiscoveryRunCandidate({
          documentId: doc.document.id,
          contentHash: doc.document.content_hash,
          hasContent: doc.content_markdown !== undefined,
          force: input.force === true,
          processedHashes,
          piiPolicyHash,
          modelFingerprint,
          historyFingerprint:
            this.historySupplement?.historyWatermarkFor?.(doc.document.id) ?? null,
        }),
    );

    const now = new Date().toISOString();
    const jobId = `job_${crypto.randomUUID()}`;
    const initialJob = createInitialDiscoveryJob(jobId, input, candidates.length, now);
    this.store.discoveryJobs?.insertJob(initialJob);
    this.activeJobId = jobId;

    const promise = this.executeJobAsync({
      jobId,
      input,
      slot,
      apiKey,
      egress,
      documents,
      candidates,
      piiPolicyHash,
      modelFingerprint,
      processedHashes,
      onTerminal: options?.onTerminal,
    });
    this.runningPromises.set(jobId, promise);
    void promise.finally(() => {
      this.runningPromises.delete(jobId);
      if (this.activeJobId === jobId) {
        this.activeJobId = null;
      }
    });
    return initialJob;
  }

  private async executeJobAsync(params: {
    readonly jobId: string;
    readonly input: StartDiscoveryJobRequest;
    readonly slot: ReturnType<typeof resolveEffectiveModelConfig>["slot"];
    readonly apiKey: string;
    readonly egress: ReturnType<typeof classifyEgress>;
    readonly documents: ReturnType<typeof resolveAuthorizedScopeDocuments>["documents"];
    readonly candidates: ReturnType<typeof resolveAuthorizedScopeDocuments>["documents"];
    readonly piiPolicyHash: string;
    readonly modelFingerprint: string;
    readonly processedHashes: Readonly<Record<string, string>>;
    readonly onTerminal?: (job: DiscoveryJob) => void;
  }): Promise<DiscoveryJob> {
    const runId = crypto.randomUUID();
    const totals: RunTotals = emptyRunTotals();
    const docErrors: DiscoveryJobDocError[] = [];
    const skippedPlanHashes: Record<string, string> = {};
    const succeededPlanHashes: Record<string, string> = {};
    const truncatedPlanHashes: Record<string, string> = {};
    const relPathByDocId = new Map(
      params.documents.map((doc) => [doc.document.id, doc.document.relative_path]),
    );
    let committedDocs = 0;
    let cachedChunks = 0;

    const finalize = (status: "completed" | "failed", errorMessage?: string): DiscoveryJob => {
      finalizeDiscoveryJob(this.store, {
        jobId: params.jobId,
        runId,
        scope: params.input.scope,
        documentIds: params.documents.map((d) => d.document.id),
        processedHashes: params.processedHashes,
        succeededPlanHashes,
        skippedPlanHashes,
        truncatedPlanHashes,
        totals,
        docErrors,
        allPurePiiSkipped: totals.processed === 0 && totals.piiSkipped > 0,
        committedDocs,
        cachedChunks,
        status,
        errorMessage,
      });
      const finalJob = this.getJob(params.jobId)!;
      params.onTerminal?.(finalJob);
      return finalJob;
    };

    try {
      if (params.candidates.length === 0) {
        return finalize("completed");
      }

      this.store.discoveryJobs?.updateJob(params.jobId, { phase: "grounding" });
      const ontology = this.store.getOntology();
      const decisions = this.store.getDecisions();
      const certified = this.listCertifiedConcepts();
      const relationTypeLines = ontology.relation_types.map(
        (def) => `- ${def.key}（${def.display_name}）`,
      );
      const preferencePrefix = ontology.ai_preferences?.discovery_prompt_prefix ?? "";
      const promptVer = computeDiscoveryPromptVer({ preferencePrefix, relationTypeLines });
      const piiConfig = this.security?.getPiiConfig();
      const piiSkipForCloud = Boolean(
        piiConfig?.enabled_for_cloud && piiConfig.mode === "skip_document",
      );

      const { plans, skippedOrEmptyDocs } = await buildCandidateDocumentPlans({
        store: this.store,
        candidates: params.candidates,
        certified,
        baseUrl: params.slot.base_url,
        egress: params.egress,
        piiGuard: this.piiGuard,
        piiSkipForCloud,
        piiPolicyHash: params.piiPolicyHash,
        auditor: this.auditor,
        totals,
        skippedPlanHashes,
        historySupplement: this.historySupplement?.resolve,
        historyWatermarkFor: this.historySupplement?.historyWatermarkFor,
      });
      committedDocs += skippedOrEmptyDocs;

      const totalChunks = plans.reduce((sum, p) => sum + p.units.length, 0);
      this.store.discoveryJobs?.updateJob(params.jobId, {
        phase: "extracting",
        committed_docs: committedDocs,
        total_chunks: totalChunks,
        pii_redacted_count: totals.piiRedacted,
        pii_skipped_count: totals.piiSkipped,
      });

      const processCtx = {
        store: this.store,
        slot: params.slot,
        apiKey: params.apiKey,
        ontology,
        decisions,
        certified,
        relationTypeLines,
        preferencePrefix,
        runId,
        llm: { callLlm: this.callLlm, auditor: this.auditor },
        persistDeps: { store: this.store, piiGuard: this.piiGuard, runId },
        chunkCache: {
          modelId: params.modelFingerprint,
          promptVer,
          bypassRead: params.input.force === true,
        },
        historyRecheck: async (supplement: DiscoveryHistorySupplementRef) =>
          (await this.historySupplement?.recheck(supplement)) ?? null,
      };

      const pushProgress = () => {
        this.store.discoveryJobs?.updateJob(params.jobId, {
          committed_docs: committedDocs,
          failed_docs: docErrors.length,
          cached_chunks: cachedChunks,
          pending_concepts_added: totals.pendingAdded,
          clusters_added: totals.clustersAdded,
          pending_relations_added: totals.pendingRelationsAdded,
          filtered_hallucination_count: totals.filtered,
          incomplete_batches: totals.repairedBatches + totals.truncatedBatches,
          doc_errors: docErrors,
        });
      };

      await runDiscoveryPlansConcurrent({
        plans,
        processCtx,
        modelFingerprint: params.modelFingerprint,
        relPathByDocId,
        retryDelayMs: this.retryDelayMs,
        totals,
        docErrors,
        succeededPlanHashes,
        truncatedPlanHashes,
        onDocumentCommitted: (docCached) => {
          committedDocs += 1;
          cachedChunks += docCached;
          pushProgress();
        },
        onDocumentFailed: (docCached) => {
          cachedChunks += docCached;
          pushProgress();
        },
      });

      this.store.discoveryJobs?.updateJob(params.jobId, { phase: "clustering" });
      const clustering = resolveEffectiveModelConfig(
        "clustering",
        this.security?.getAiModelsConfig(),
      );
      if (clustering.slot.enabled && plans.length > 0) {
        totals.clustersAdded += await runCrossDocSynonymClustering({
          slot: clustering.slot,
          apiKey: clustering.apiKey,
          ontology,
          certified,
          runId,
          documentCount: plans.length,
          callLlm: this.clusteringLlm,
          auditor: this.auditor,
          persistDeps: { store: this.store, piiGuard: this.piiGuard, runId },
        });
      }

      const terminalStatus: "completed" | "failed" = docErrors.length > 0 ? "failed" : "completed";
      const summaryErr =
        docErrors.length > 0 ? `${docErrors.length} 篇文档 AI 发现失败` : undefined;
      return finalize(terminalStatus, summaryErr);
    } catch (err) {
      return finalize("failed", summarizeDocFailureReason(err));
    }
  }

  private listCertifiedConcepts(): Concept[] {
    return [...this.store.conceptsById.values()]
      .filter((rec) => isCertifiedValidConcept(rec.concept))
      .map((rec) => rec.concept);
  }
}
