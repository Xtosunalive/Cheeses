import {
  type AiLastRunSummary,
  type AiStatusResponse,
  CheesesError,
  type LocalModelProbeResponse,
  type TestAiModelRequest,
  type TestAiModelResponse,
  type UpdateAiModelsRequest,
  type UpdateAiModelsResponse,
} from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import type { LocalSecurityManager } from "../../core/local-security.js";
import { classifyEgress, evaluatePolicy } from "../../core/policy.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { callEmbeddings } from "./embedding-client.js";
import { callChatCompletion } from "./llm-client.js";
import { probeLocalModels } from "./local-probe.js";
import {
  aiProviderDisplay,
  describeSlotConfigGap,
  isLoopbackBaseUrl,
  resolveAiModelSlotsWithStorage,
  resolveAiTimeoutMs,
  resolveEffectiveModelConfig,
  toAiModelsConfigView,
} from "./model-config.js";
import { PiiGuard } from "./pii-guard.js";
import {
  classifyDocCompileState,
  computeDiscoveryModelFingerprint,
  computePiiPolicyHash,
} from "./watermark.js";

/**
 * AI 引擎域门面（M8：模型槽位状态 + 连通实测；ADR-051 / 契约 07 §2.2）：
 * - `GET /api/ai/status`：`.env` 脱敏槽位（每次现读 env）+ `last_run`（M8 期
 *   发现管线未上线，返回 null 是诚实态）+ `pending_delta_docs_count`
 *   （`sync_status='drifted' && ai_batch_allowed=1` 计数）；
 * - `POST /api/ai/models/test`：按任务实测连通，**绝不静默回落**；未配置/端点错误
 *   均以 200 契约形态 `{ ok:false, error }` 明确报出缺失/出错键位（UI 单形态消费）；
 *   两次连通测试调用（无论成败）均写 `ai_audit_logs`（category llm_call，不含正文）。
 * M9 的 discovery 管线 / wiki 起草与 `POST /api/ai/discovery/run` 路由一律不在本期
 * （ADR-055：M8 严禁提前实现 discovery 守门链路由）。
 */
export class AiService {
  private readonly store: ReadModelStore;
  private readonly security: LocalSecurityManager;
  readonly piiGuard: PiiGuard;
  private embeddingStatusReader?: () => {
    readonly isolated_count: number;
    readonly last_error: string | null;
    readonly indexed_count: number;
    readonly syncing: boolean;
  };
  private summaryStatusReader?: () => { readonly stale_document_count: number };
  private onEmbeddingSyncRequested: (() => void) | null = null;

  constructor(store: ReadModelStore, security: LocalSecurityManager) {
    this.store = store;
    this.security = security;
    this.piiGuard = new PiiGuard(security);
  }

  setEmbeddingStatusReader(
    reader: () => {
      readonly isolated_count: number;
      readonly last_error: string | null;
      readonly indexed_count: number;
      readonly syncing: boolean;
    },
  ): void {
    this.embeddingStatusReader = reader;
  }

  setOnEmbeddingSyncRequested(cb: (() => void) | null): void {
    this.onEmbeddingSyncRequested = cb;
  }

  setSummaryStatusReader(reader: () => { readonly stale_document_count: number }): void {
    this.summaryStatusReader = reader;
  }

  getStatus(): AiStatusResponse {
    const storedModels = this.security.getAiModelsConfig();
    const models = resolveAiModelSlotsWithStorage(storedModels);
    const ai_models_config = toAiModelsConfigView(storedModels);
    const lastRun = this.store.getLatestAiRun();
    const last_run: AiLastRunSummary | null = lastRun
      ? {
          run_id: lastRun.run_id,
          task_type: lastRun.task_type,
          status: lastRun.status,
          started_at: lastRun.started_at,
        }
      : null;

    const ignorePaths = this.store.getOntology().ignore_paths;
    const { access_policy } = this.store.getAccessPolicyState();
    const chatSlot = models.find((slot) => slot.task === "chat");
    const embeddingSlot = models.find((slot) => slot.task === "embedding");
    const chatEgress = chatSlot?.enabled === true ? classifyEgress(chatSlot.base_url) : undefined;
    const embeddingEgress =
      embeddingSlot?.enabled === true ? classifyEgress(embeddingSlot.base_url) : undefined;
    const policyFacts = {
      access_policy,
      ignore_path_prefixes: ignorePaths.map((entry) => entry.path_prefix),
    };
    const piiPolicyHash = computePiiPolicyHash(this.security.getPiiConfig());
    const latestTerminal =
      lastRun && lastRun.status !== "running" ? lastRun : this.store.getLatestCompletedRun("chat");
    const processedHashes = latestTerminal?.doc_hashes ?? {};
    const authorizedDocs = this.store.listDocuments().filter(
      (runtimeDoc) =>
        !runtimeDoc.document.excluded_by_blacklist &&
        !isBlacklistedRelPath(runtimeDoc.document.relative_path, ignorePaths) &&
        evaluatePolicy(
          { kind: "local_owner" },
          "ai.batch_compile",
          {
            kind: "document",
            document_id: runtimeDoc.document.id,
            relative_path: runtimeDoc.document.relative_path,
          },
          chatEgress ?? "cloud_api",
          policyFacts,
        ).decision === "allow",
    );
    let pendingDeltaDocsCount = 0;
    let piiSkippedDocsCount = 0;
    const chatModelFingerprint = chatSlot ? computeDiscoveryModelFingerprint(chatSlot) : "";
    for (const runtimeDoc of authorizedDocs) {
      const state = classifyDocCompileState(
        runtimeDoc.document.id,
        runtimeDoc.document.content_hash,
        processedHashes,
        piiPolicyHash,
        chatModelFingerprint,
      );
      if (state === "pending") {
        pendingDeltaDocsCount += 1;
      } else if (state === "pii_skipped") {
        piiSkippedDocsCount += 1;
      }
    }

    const embSummary = this.embeddingStatusReader?.();
    const summaryStatus = this.summaryStatusReader?.();
    const embeddingEnabled = Boolean(embeddingSlot?.enabled);
    return {
      models,
      ai_models_config,
      last_run,
      pending_delta_docs_count: pendingDeltaDocsCount,
      stale_summary_docs_count: summaryStatus?.stale_document_count ?? 0,
      pii_skipped_docs_count: piiSkippedDocsCount,
      authorized_docs_count: authorizedDocs.length,
      ...(chatEgress ? { chat_egress: chatEgress } : {}),
      ...(embeddingEgress ? { embedding_egress: embeddingEgress } : {}),
      embedding_index_enabled: embeddingEnabled,
      ...(embSummary
        ? {
            embedding_isolated_count: embSummary.isolated_count,
            embedding_last_error: embSummary.last_error,
            embedding_indexed_count: embSummary.indexed_count,
            embedding_syncing: embSummary.syncing,
          }
        : {}),
    };
  }

  /** `PATCH /api/settings/ai-models`（ADR-058）：原子保存页面模型配置至 0600 local-security.json。 */
  updateAiModels(input: UpdateAiModelsRequest): UpdateAiModelsResponse {
    const stored = this.security.updateAiModels(input);
    const models = resolveAiModelSlotsWithStorage(stored);
    const embeddingSlot = models.find((slot) => slot.task === "embedding");
    const embeddingEnabled = Boolean(embeddingSlot?.enabled);
    if (
      embeddingEnabled &&
      (input.overrides?.embedding !== undefined || input.sync_embedding_now === true)
    ) {
      this.onEmbeddingSyncRequested?.();
    }
    return {
      models,
      ai_models_config: toAiModelsConfigView(stored),
      embedding_index_enabled: embeddingEnabled,
    };
  }

  /** `POST /api/ai/models/test`：单任务连通实测（0 明文密钥；失败在契约形态内报错）。 */
  async testModel(input: TestAiModelRequest): Promise<TestAiModelResponse> {
    const { slot, apiKey } = resolveEffectiveModelConfig(
      input.task,
      this.security.getAiModelsConfig(),
    );
    const startedAt = Date.now();
    const provider = aiProviderDisplay(slot.base_url);
    const latency = () => Math.max(0, Date.now() - startedAt);

    // 未配置/配置不完整：200 { ok:false } 明确报出缺失项（本机回环地址允许无密钥）
    const requiresKey = !isLoopbackBaseUrl(slot.base_url);
    if (!slot.enabled || (requiresKey && !slot.api_key_configured)) {
      const missing = describeSlotConfigGap(slot);
      const error = `模型任务「${input.task}」未配置：缺少 ${missing.join("、")}（单任务留空即关闭该任务）。`;
      this.appendTestAudit({
        operation: input.task,
        provider,
        requestModel: slot.model,
        status: "error",
        detailSummary: `连通测试未配置：缺失 ${missing.join("、")}`,
        durationMs: latency(),
      });
      return { ok: false, provider, model: slot.model, latency_ms: latency(), error };
    }

    try {
      if (input.task === "embedding") {
        const embResult = await callEmbeddings({
          slot,
          apiKey,
          timeoutMs: resolveAiTimeoutMs(),
          inputs: ["cheeses embedding connectivity check"],
        });
        this.appendTestAudit({
          operation: input.task,
          provider,
          requestModel: slot.model,
          responseModel: embResult.model,
          inputTokens: embResult.input_tokens,
          outputTokens: null,
          finishReason: "ok",
          status: "ok",
          detailSummary: "连通测试成功",
          durationMs: embResult.latency_ms,
        });
        return {
          ok: true,
          provider,
          model: embResult.model,
          latency_ms: embResult.latency_ms,
        };
      }

      const result = await callChatCompletion({
        slot,
        apiKey,
        timeoutMs: resolveAiTimeoutMs(),
        messages: [{ role: "user", content: "连通测试：请原样回复 OK" }],
      });
      this.appendTestAudit({
        operation: input.task,
        provider: result.provider,
        requestModel: result.request_model,
        responseModel: result.response_model,
        inputTokens: result.input_tokens,
        outputTokens: result.output_tokens,
        finishReason: result.finish_reason,
        status: "ok",
        detailSummary: "连通测试成功",
        durationMs: result.latency_ms,
      });
      return {
        ok: true,
        provider: result.provider,
        model: result.response_model,
        latency_ms: result.latency_ms,
      };
    } catch (err) {
      // 端点错误（502/503/504）：同样以 200 契约形态明确报出错键位，绝不回落
      const message =
        err instanceof CheesesError
          ? err.message
          : "连通测试失败：模型端点返回了未知错误，请检查端点配置。";
      this.appendTestAudit({
        operation: input.task,
        provider,
        requestModel: slot.model,
        status: "error",
        detailSummary: `连通测试失败：${message}`,
        durationMs: latency(),
      });
      return { ok: false, provider, model: slot.model, latency_ms: latency(), error: message };
    }
  }

  async probeLocalModels(): Promise<LocalModelProbeResponse> {
    return probeLocalModels();
  }

  /** 连通测试审计（category llm_call，仅记脱敏元数据，0 正文 0 密钥）。 */
  private appendTestAudit(entry: {
    readonly operation: string;
    readonly provider: string;
    readonly requestModel: string;
    readonly responseModel?: string;
    readonly inputTokens?: number | null;
    readonly outputTokens?: number | null;
    readonly finishReason?: string;
    readonly status: "ok" | "error";
    readonly detailSummary: string;
    readonly durationMs: number;
  }): void {
    this.store.appendAiAuditLog(
      {
        category: "llm_call",
        operation: entry.operation,
        actor: "LocalOwner",
        provider: entry.provider,
        request_model: entry.requestModel,
        response_model: entry.responseModel ?? "",
        input_tokens: entry.inputTokens ?? null,
        output_tokens: entry.outputTokens ?? null,
        finish_reason: entry.finishReason ?? "",
        status: entry.status,
        ref_ids: [],
        detail_summary: entry.detailSummary,
        duration_ms: entry.durationMs,
      },
      this.auditRetentionDays(),
    );
  }

  private auditRetentionDays(): number | undefined {
    // 审计保留天数随安全配置（0600 local-security.json）一并读取；失败不阻断主流程
    try {
      return this.security.getAuditRetentionDays();
    } catch {
      return undefined;
    }
  }
}

// 仅导出跨域/组合根真实消费的公共面（knip 0 死导出纪律；pii-guard / llm-client /
// model-config 的内部工具由本域内部与镜像单测直接消费，不经门面二次转出）。
export {
  aiProviderDisplay,
  describeSlotConfigGap,
  isLoopbackBaseUrl,
  resolveAiModelSlotFromTask,
  resolveAiModelSlots,
  resolveAiTimeoutMs,
} from "./model-config.js";
export { callChatCompletion } from "./llm-client.js";
// v3.7 W3 证据组适配复用围栏与模型指纹（UI-R9-02；经门面消费，Rule 5a 禁深导私有文件）。
export { computePiiPolicyHash } from "./watermark.js";
export { resolveEffectiveModelConfig } from "./model-config.js";
export { PiiGuard } from "./pii-guard.js";
export { EmbeddingQueueService } from "./embedding-queue.js";
