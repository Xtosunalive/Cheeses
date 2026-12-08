import {
  CheesesError,
  type Concept,
  type DiscoveryRunRequest,
  type DiscoveryRunResponse,
  isCertifiedValidConcept,
} from "@cheeses/shared";
import type { LocalSecurityManager } from "../../core/local-security.js";
import { classifyEgress } from "../../core/policy.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { DiscoveryRunAuditLog, type DiscoveryRunAuditor } from "./discovery-audit.js";
import {
  computeDiscoveryPromptVer,
  recordSingleDocDiscoveryOutcome,
  summarizeDocFailureReason,
} from "./discovery-chunk-cache.js";
import { runCrossDocSynonymClustering } from "./discovery-clustering.js";
import { executeDocumentPlan } from "./discovery-document-plan.js";
import type { DiscoveryLlmCaller } from "./discovery-llm-call.js";
import {
  type DocumentProcessPlan,
  type RunTotals,
  buildDiscoveryResponse,
  emptyRunTotals,
  finishDiscoveryRun,
  planDocumentChunks,
  resolveAuthorizedScopeDocuments,
} from "./discovery-run-types.js";
import { retrieveGroundingConcepts } from "./grounding-retriever.js";
import { callChatCompletion } from "./llm-client.js";
import { resolveEffectiveModelConfig } from "./model-config.js";
import type { PiiGuard } from "./pii-guard.js";
import {
  classifyDocCompileState,
  computeDiscoveryModelFingerprint,
  computePiiPolicyHash,
  encodePiiSkippedWatermark,
  encodeTruncatedWatermark,
} from "./watermark.js";

/**
 * 两阶段按需增量 LLM 发现管线（ADR-052 / ADR-058 / v1.3 ADR-073）：core/policy 策略门 →
 * 增量水位 → 块级并发 2（PII / 围栏 / VAL-08）→ 跨篇同义归并 → 全部提案仅落
 * `.cheeses/index.sqlite` 绝不触真身。
 */

export type { DiscoveryLlmCaller };

export interface DiscoveryPipelineDeps {
  readonly store: ReadModelStore;
  readonly piiGuard: PiiGuard;
  readonly security?: LocalSecurityManager;
  readonly callLlm?: DiscoveryLlmCaller;
  /** 跨篇归并独立调用口（测试替身缝）；缺省回落 callLlm。 */
  readonly clusteringLlm?: DiscoveryLlmCaller;
}

const DISCOVERY_CONCURRENCY = 2;

/**
 * 水位基线解析（M18 / ADR-093）：取「最新终态运行」的 doc_hashes——每个终态运行都
 * 全量携带上一基线 ∪ 本轮 completed/pii_skipped/truncated 水位，因此 failed 运行中
 * 记下的截断保留水位同样延续到下一轮基线（防重复白烧 Token 不因运行失败而失效）；
 * 仅有 running 中运行时回落最近完成运行（其 doc_hashes 为更早基线）。
 */
function resolveBaselineWatermarks(store: ReadModelStore): {
  readonly doc_hashes: Readonly<Record<string, string>>;
} | null {
  const latest = store.getLatestAiRun();
  if (latest && latest.status !== "running") {
    return { doc_hashes: latest.doc_hashes };
  }
  const latestCompleted = store.getLatestCompletedRun("discovery");
  return latestCompleted ? { doc_hashes: latestCompleted.doc_hashes } : null;
}

export class DiscoveryPipeline {
  private readonly store: ReadModelStore;
  private readonly piiGuard: PiiGuard;
  private readonly security: LocalSecurityManager | undefined;
  private readonly callLlm: DiscoveryLlmCaller;
  private readonly clusteringLlm: DiscoveryLlmCaller;
  private readonly auditor: DiscoveryRunAuditor;
  private currentRunId: string | null = null;
  /** P1 #3（复核修订）：与 `DiscoveryJobRunner` 共享的单飞互斥锁（回调由组合根注入）。 */
  private assertNoActiveExternalJob: (() => void) | null = null;

  constructor(deps: DiscoveryPipelineDeps) {
    this.store = deps.store;
    this.piiGuard = deps.piiGuard;
    this.security = deps.security;
    this.callLlm = deps.callLlm ?? callChatCompletion;
    this.clusteringLlm = deps.clusteringLlm ?? this.callLlm;
    this.auditor = new DiscoveryRunAuditLog(deps.store);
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

  /** 按需触发两阶段发现（路由入口）。全部提案仅落派生层。 */
  async runDiscovery(input: DiscoveryRunRequest): Promise<DiscoveryRunResponse> {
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

    // 1. 范围解析 + 统一策略裁决（v1.3：core/policy 唯一裁决 + 单次确认审计落账）
    const egress = classifyEgress(slot.base_url);
    const { documents, consentedDocIds } = resolveAuthorizedScopeDocuments(this.store, input, {
      egress,
    });
    if (consentedDocIds.length > 0) {
      this.auditor.appendConsentAudit(consentedDocIds, egress);
    }

    // 2. 多态增量水位（ADR-083 三态 + M18 第 4 态 truncated：force 全量重跑；隐私跳过
    //    记 (content_hash, pii_policy_hash) 独立态；持续截断记 truncated:<模型指纹>:<内容
    //    哈希> 保留态——同模型同内容防重复白烧 Token，换模型或改文后自动回流待扫描）
    const piiPolicyHash = this.security ? computePiiPolicyHash(this.security.getPiiConfig()) : "";
    const modelFingerprint = computeDiscoveryModelFingerprint(slot);
    const baseline = input.force ? null : resolveBaselineWatermarks(this.store);
    const processedHashes = baseline?.doc_hashes ?? {};
    const candidates = documents.filter(
      (doc) =>
        doc.content_markdown !== undefined &&
        (input.force === true ||
          classifyDocCompileState(
            doc.document.id,
            doc.document.content_hash,
            processedHashes,
            piiPolicyHash,
            modelFingerprint,
          ) === "pending"),
    );

    const runId = crypto.randomUUID();
    this.currentRunId = runId;
    this.store.insertAiRun({
      run_id: runId,
      idempotency_key: `${input.scope}:${[...candidates]
        .map((doc) => `${doc.document.id}@${doc.document.content_hash}`)
        .sort()
        .join(",")}`,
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

    // 3. 逐篇出域计划：切块 + PII 策略守卫（skip 命中 → 整篇 0 出网）
    const ontology = this.store.getOntology();
    const decisions = this.store.getDecisions();
    const certified = this.listCertifiedConcepts();
    const relationTypeLines = ontology.relation_types.map(
      (def) => `- ${def.key}（${def.display_name}）`,
    );
    const plans: DocumentProcessPlan[] = [];
    const skippedPlanHashes: Record<string, string> = {};
    const piiConfig = this.security?.getPiiConfig();
    const piiSkipForCloud = Boolean(
      piiConfig?.enabled_for_cloud && piiConfig.mode === "skip_document",
    );
    for (const runtime of candidates) {
      const plan = planDocumentChunks(runtime, slot.base_url, this.piiGuard, {
        resolveForChunk: (chunkText) =>
          retrieveGroundingConcepts({
            store: this.store,
            certified,
            docRuntime: runtime,
            chunkText,
            egress,
            piiSkipForCloud,
          }).referenceBlock,
      });
      if (plan.skipped) {
        totals.piiSkipped += 1;
        if (piiPolicyHash.length > 0) {
          skippedPlanHashes[runtime.document.id] = encodePiiSkippedWatermark(
            runtime.document.content_hash,
            piiPolicyHash,
          );
        }
        this.auditor.appendPiiAudit(
          "skipped",
          runtime.document.id,
          `含敏感项按策略自动跳过（${plan.piiHitSummary}）`,
        );
        continue;
      }
      if (plan.plan) {
        plans.push(plan.plan);
        totals.piiRedacted += plan.plan.piiRedactedCount;
        if (plan.plan.piiRedactedCount > 0) {
          this.auditor.appendPiiAudit(
            "ok",
            runtime.document.id,
            `自动脱敏 ${plan.plan.piiRedactedCount} 处后发送（回包当次还原）`,
          );
        }
      }
    }

    // 4. 并发 2 执行块级调用 + 块缓存复用 + VAL-08 校验门 + 派生层落库（端点异常记 failed 并重抛）
    const preferencePrefix = ontology.ai_preferences?.discovery_prompt_prefix ?? "";
    const promptVer = computeDiscoveryPromptVer({ preferencePrefix, relationTypeLines });
    const processCtx = {
      slot,
      apiKey,
      ontology,
      decisions,
      certified,
      relationTypeLines,
      preferencePrefix,
      runId,
      llm: { callLlm: this.callLlm, auditor: this.auditor },
      persistDeps: { store: this.store, piiGuard: this.piiGuard, runId },
      chunkCache: {
        modelId: modelFingerprint,
        promptVer,
        bypassRead: input.force === true,
      },
    };
    const planQueue = [...plans];
    const succeededPlanHashes: Record<string, string> = {};
    /** M18（ADR-093）：持续截断的文档记 truncated 水位，完成水位不推进。 */
    const truncatedPlanHashes: Record<string, string> = {};
    let succeededPlansCount = 0;
    const workerCount = Math.min(DISCOVERY_CONCURRENCY, planQueue.length);
    try {
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          for (let plan = planQueue.shift(); plan; plan = planQueue.shift()) {
            const result = await executeDocumentPlan(plan, { ...processCtx, store: this.store });
            totals.processed += 1;
            totals.pendingAdded += result.pendingAdded;
            totals.clustersAdded += result.clustersAdded;
            totals.pendingRelationsAdded += result.pendingRelationsAdded;
            totals.filtered += result.filtered;
            totals.failedBatches += result.failedBatches;
            totals.repairedBatches += result.repairedBatches;
            totals.truncatedBatches += result.truncatedBatches;
            if (result.failedBatches === 0) {
              succeededPlanHashes[plan.documentId] = plan.contentHash;
              succeededPlansCount += 1;
            } else if (result.truncatedBatches > 0) {
              truncatedPlanHashes[plan.documentId] = encodeTruncatedWatermark(
                modelFingerprint,
                plan.contentHash,
              );
            }
          }
        }),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "发现管线执行失败";
      finishDiscoveryRun(
        this.store,
        runId,
        "failed",
        totals,
        documents.map((doc) => doc.document.id),
        { ...processedHashes },
        message,
      );
      if (input.scope === "document" && documents[0]) {
        recordSingleDocDiscoveryOutcome(this.store, {
          runId,
          documentId: documents[0].document.id,
          relativePath: documents[0].document.relative_path,
          ok: false,
          reason: summarizeDocFailureReason(err),
        });
      }
      this.currentRunId = null;
      throw err;
    }

    // 5. 阶段 2 跨篇同义归并（ADR-058）：独立 clustering 槽位解析（页面覆盖 → 统一默认 →
    //    .env，留空不回落）；内部强制云端白名单硬门与 PiiGuard，失败仅记审计返回 0。
    const clustering = resolveEffectiveModelConfig(
      "clustering",
      this.security?.getAiModelsConfig(),
    );
    if (clustering.slot.enabled) {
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

    const status: "completed" | "failed" | "skipped_pii" =
      totals.processed === 0 && totals.piiSkipped > 0
        ? "skipped_pii"
        : totals.failedBatches > 0 && succeededPlansCount === 0
          ? "failed"
          : "completed";
    const processedIds = plans.map((plan) => plan.documentId);
    finishDiscoveryRun(this.store, runId, status, totals, processedIds, {
      ...processedHashes,
      ...skippedPlanHashes,
      ...succeededPlanHashes,
      ...truncatedPlanHashes,
    });
    if (input.scope === "document" && documents[0]) {
      recordSingleDocDiscoveryOutcome(this.store, {
        runId,
        documentId: documents[0].document.id,
        relativePath: documents[0].document.relative_path,
        ok: status !== "failed",
        reason:
          totals.truncatedBatches > 0
            ? "结构化输出截断，缩量重试后仍未闭合"
            : "模型返回格式异常，未能提取有效概念",
      });
    }
    this.currentRunId = null;
    return buildDiscoveryResponse(runId, status, totals);
  }

  private listCertifiedConcepts(): Concept[] {
    return [...this.store.conceptsById.values()]
      .filter((rec) => isCertifiedValidConcept(rec.concept))
      .map((rec) => rec.concept);
  }
}
