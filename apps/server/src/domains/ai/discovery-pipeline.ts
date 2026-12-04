import {
  type AiModelSlot,
  CheesesError,
  type Concept,
  type DecisionEntry,
  type DiscoveryRunRequest,
  type DiscoveryRunResponse,
  type OntologyFile,
  normalizeTerm,
} from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { matchesDomainDirPrefix } from "../ontology/index.js";
import { DiscoveryRunAuditLog, type DiscoveryRunAuditor } from "./discovery-audit.js";
import { buildContextNameSet } from "./discovery-gates.js";
import { type DiscoveryLlmCaller, callDiscoveryChunk } from "./discovery-llm-call.js";
import {
  gateAndStoreClusters,
  gateAndStoreConcept,
  gateAndStoreRelations,
} from "./discovery-persist.js";
import {
  type DocumentProcessPlan,
  type RunTotals,
  buildDiscoveryResponse,
  emptyRunTotals,
  finishDiscoveryRun,
  planDocumentChunks,
  resolveScopeDocuments,
} from "./discovery-run-types.js";
import { callChatCompletion } from "./llm-client.js";
import { resolveAiModelSlotFromTask } from "./model-config.js";
import type { PiiGuard } from "./pii-guard.js";

/**
 * 两阶段按需增量 LLM 发现管线编排（ADR-052，契约 07 §2.2 `AI_DISCOVERY_RUN` 路由）：
 * - 授权硬门：document/directory 范围内任一文档 `ai_accessible_all=0` 即 403 全单拒绝
 *   （多域全授权 Fail-Closed，0 出网）；`incremental_authorized` 天然仅处理授权文档；
 * - 增量水位：按 `(document_id, content_hash)` 跨运行合并（空跑/失败/PII 跳过不抹基线）；
 * - 块级执行（并发 2）：计划/调用/校验门/落库分别见 discovery-run-types /
 *   discovery-llm-call / discovery-persist / discovery-audit；
 * - 载体铁律：全部提案仅写 `.cheeses/index.sqlite`，绝不触 `concepts/`、
 *   `relations.yaml` 与 Git；回包占位符经当次内存还原，绝不残留。
 */

export type { DiscoveryLlmCaller };

export interface DiscoveryPipelineDeps {
  readonly store: ReadModelStore;
  readonly piiGuard: PiiGuard;
  readonly callLlm?: DiscoveryLlmCaller;
}

const DISCOVERY_CONCURRENCY = 2;

export class DiscoveryPipeline {
  private readonly store: ReadModelStore;
  private readonly piiGuard: PiiGuard;
  private readonly callLlm: DiscoveryLlmCaller;
  private readonly auditor: DiscoveryRunAuditor;
  private currentRunId: string | null = null;

  constructor(deps: DiscoveryPipelineDeps) {
    this.store = deps.store;
    this.piiGuard = deps.piiGuard;
    this.callLlm = deps.callLlm ?? callChatCompletion;
    this.auditor = new DiscoveryRunAuditLog(deps.store);
  }

  /** 组合根注入审计保留天数读取器（读取失败不阻断主流程）。 */
  setAuditRetentionResolver(resolver: (() => number) | null): void {
    this.auditor.setRetentionResolver(resolver);
  }

  /** 按需触发两阶段发现（路由入口）。全部提案仅落派生层。 */
  async runDiscovery(input: DiscoveryRunRequest): Promise<DiscoveryRunResponse> {
    if (this.currentRunId) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "已有一次 AI 发现正在运行，请等待其完成后再触发。",
        { remediation: "可在「设置 → 运行日志」观察运行流水后再试。" },
      );
    }
    const slot = resolveAiModelSlotFromTask("discovery");
    if (!slot.enabled) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "发现模型尚未配置，无法执行 AI 发现（单任务留空即关闭该任务）。",
        {
          details: [{ field: "CHEESES_AI_DISCOVERY_BASE_URL", message: "发现槽位未配置" }],
          remediation: "请在「设置 → 模型」或 .env 中配置发现端点与模型后重试。",
        },
      );
    }
    const apiKey = process.env[slot.api_key_var] ?? "";

    // 1. 范围解析 + 授权硬门：document/directory 显式范围 Fail-Closed（任一未授权 →
    //    403 全单拒绝，0 出网）；incremental_authorized 天然仅处理授权文档（未授权静默跳过）
    let documents = resolveScopeDocuments(this.store, input);
    if (input.scope === "incremental_authorized") {
      documents = documents.filter((doc) => doc.ai_accessible_all === 1);
    }
    const unauthorized = documents.filter((doc) => doc.ai_accessible_all !== 1);
    if (unauthorized.length > 0) {
      throw new CheesesError(
        403,
        "AI_SCOPE_FORBIDDEN",
        "目标内容所属知识域未开放云端处理，已按授权边界拦截本次发现（未授权文档不会发往云端）。",
        {
          details: [
            {
              field: "scope",
              message: `本次范围含 ${unauthorized.length} 篇未授权文档（多域全授权 Fail-Closed）`,
            },
          ],
          remediation: "请先在「设置 → 知识域」对该文档所属逻辑域开启「允许 AI / MCP 访问」。",
        },
      );
    }

    // 2. 增量水位（force 全量重跑；被 PII 跳过的文档不记水位，切换策略后可复跑）
    const baseline = input.force ? null : this.store.getLatestCompletedRun("discovery");
    const processedHashes = baseline?.doc_hashes ?? {};
    const candidates = documents.filter(
      (doc) =>
        doc.content_markdown !== undefined &&
        processedHashes[doc.document.id] !== doc.document.content_hash,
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
      // 空跑不抹基线：水位跨运行合并（否则空闲运行会让下一次增量全量重跑）
      finishDiscoveryRun(
        this.store,
        runId,
        "completed",
        totals,
        documents.map((doc) => doc.document.id),
        {
          ...processedHashes,
        },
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
    for (const runtime of candidates) {
      const plan = planDocumentChunks(runtime, slot.base_url, this.piiGuard);
      if (plan.skipped) {
        totals.piiSkipped += 1;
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

    // 4. 并发 2 执行块级调用 + VAL-08 校验门 + 派生层落库（端点异常记 failed 并重抛）
    const processCtx = {
      slot,
      apiKey,
      ontology,
      decisions,
      certified,
      relationTypeLines,
      preferencePrefix: ontology.ai_preferences?.discovery_prompt_prefix ?? "",
      runId,
      llm: { callLlm: this.callLlm, auditor: this.auditor },
      persistDeps: { store: this.store, piiGuard: this.piiGuard, runId },
    };
    const planQueue = [...plans];
    const workerCount = Math.min(DISCOVERY_CONCURRENCY, planQueue.length);
    try {
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (true) {
            const plan = planQueue.shift();
            if (!plan) {
              return;
            }
            const result = await this.processDocumentPlan(plan, processCtx);
            totals.processed += 1;
            totals.pendingAdded += result.pendingAdded;
            totals.clustersAdded += result.clustersAdded;
            totals.pendingRelationsAdded += result.pendingRelationsAdded;
            totals.filtered += result.filtered;
            totals.failedBatches += result.failedBatches;
          }
        }),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "发现管线执行失败";
      // 端点异常不推进水位：保留基线（失败运行结束后可原样重试）
      finishDiscoveryRun(
        this.store,
        runId,
        "failed",
        totals,
        documents.map((doc) => doc.document.id),
        { ...processedHashes },
        message,
      );
      this.currentRunId = null;
      throw err;
    }

    const status: "completed" | "failed" | "skipped_pii" =
      totals.processed === 0 && totals.piiSkipped > 0
        ? "skipped_pii"
        : totals.failedBatches > 0 && totals.processed === totals.failedBatches
          ? "failed"
          : "completed";
    const processedIds = plans.map((plan) => plan.documentId);
    // 水位合并：本次处理哈希覆盖基线，未被处理（如 PII 跳过）的文档保留基线水位
    const processedHash = Object.fromEntries(
      plans.map((plan) => [plan.documentId, plan.contentHash]),
    );
    finishDiscoveryRun(this.store, runId, status, totals, processedIds, {
      ...processedHashes,
      ...processedHash,
    });
    this.currentRunId = null;
    return buildDiscoveryResponse(runId, status, totals);
  }

  // --- 内部原语 ---

  private async processDocumentPlan(
    plan: DocumentProcessPlan,
    ctx: {
      readonly slot: AiModelSlot;
      readonly apiKey: string;
      readonly ontology: OntologyFile;
      readonly decisions: readonly DecisionEntry[];
      readonly certified: readonly Concept[];
      readonly relationTypeLines: readonly string[];
      readonly preferencePrefix: string;
      readonly runId: string;
      readonly llm: { readonly callLlm: DiscoveryLlmCaller; readonly auditor: DiscoveryRunAuditor };
      readonly persistDeps: {
        readonly store: ReadModelStore;
        readonly piiGuard: PiiGuard;
        readonly runId: string;
      };
    },
  ): Promise<{
    pendingAdded: number;
    clustersAdded: number;
    pendingRelationsAdded: number;
    filtered: number;
    failedBatches: number;
  }> {
    const docRuntime = this.store.getDocumentById(plan.documentId);
    const result = {
      pendingAdded: 0,
      clustersAdded: 0,
      pendingRelationsAdded: 0,
      filtered: 0,
      failedBatches: 0,
    };
    if (!docRuntime?.content_markdown) {
      return result;
    }
    const prefs = ctx.ontology.ai_preferences;
    const runPendingKeyByName = new Map<string, string>();

    for (const unit of plan.units) {
      const parsed = await callDiscoveryChunk(
        unit,
        {
          slot: ctx.slot,
          apiKey: ctx.apiKey,
          relationTypeLines: ctx.relationTypeLines,
          preferencePrefix: ctx.preferencePrefix,
        },
        ctx.llm,
      );
      if (!parsed) {
        result.failedBatches += 1;
        continue;
      }
      const runNames: string[] = [];
      for (const concept of parsed.concepts) {
        const gate = gateAndStoreConcept(
          concept,
          unit,
          plan,
          docRuntime,
          ctx.decisions,
          ctx.persistDeps,
          ctx.certified,
        );
        if (gate.outcome === "added") {
          result.pendingAdded += 1;
        } else if (gate.outcome === "filtered") {
          result.filtered += 1;
          continue;
        }
        runNames.push(gate.name);
        if (gate.pendingKey) {
          runPendingKeyByName.set(normalizeTerm(gate.name), gate.pendingKey);
        }
      }

      const contextNames = buildContextNameSet({
        fedText: unit.chunk.fed_text,
        runCandidateNames: runNames,
        certifiedConcepts: ctx.certified,
        pendingConcepts: this.store.listPendingConcepts(),
      });

      if (prefs?.enable_relation_candidates !== false && parsed.relations.length > 0) {
        result.pendingRelationsAdded += gateAndStoreRelations(
          parsed.relations,
          {
            chunk: unit.chunk,
            contextNames,
            ontology: ctx.ontology,
            decisions: ctx.decisions,
            certified: ctx.certified,
            runNames,
            runPendingKeyByName,
            plan,
            docRuntime,
            restoreMap: unit.restoreMap,
          },
          ctx.persistDeps,
        );
      }
      if (prefs?.enable_synonym_clustering !== false && parsed.clusters.length > 0) {
        result.clustersAdded += gateAndStoreClusters(
          parsed.clusters,
          {
            certified: ctx.certified,
            pendings: this.store.listPendingConcepts(),
            runNames,
            runPendingKeyByName,
            restoreMap: unit.restoreMap,
          },
          ctx.persistDeps,
        );
      }
    }
    return result;
  }

  private listCertifiedConcepts(): Concept[] {
    return [...this.store.conceptsById.values()]
      .filter(
        (rec) => rec.concept.certification === "certified" && rec.concept.format_status === "valid",
      )
      .map((rec) => rec.concept);
  }
}
