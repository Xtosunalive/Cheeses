import type { AiModelSlot } from "@cheeses/shared";
import type { PolicyEgress } from "../../core/policy.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { DiscoveryLlmCaller } from "./discovery-llm-call.js";
import type { ChunkCallUnit } from "./discovery-run-types.js";
import { aiProviderDisplay, resolveAiModelSlotFromTask } from "./model-config.js";

/** 发现运行审计器接口（llm-call 与审计实现共用；落 ai_audit_logs 不含正文）。 */
export interface DiscoveryRunAuditor {
  setRetentionResolver(resolver: (() => number) | null): void;
  appendLlmAudit(unit: ChunkCallUnit, status: "ok" | "error", detailSummary: string): void;
  appendLlmAuditWithResult(
    unit: ChunkCallUnit,
    result: Awaited<ReturnType<DiscoveryLlmCaller>>,
    status: "ok" | "error",
  ): void;
  appendPiiAudit(status: "ok" | "skipped", documentId: string, detailSummary: string): void;
  /** 跨篇同义归并阶段审计（operation=clustering；result 为 null 时用实际生效槽位脱敏视图）。 */
  appendClusteringAudit(
    result: Awaited<ReturnType<DiscoveryLlmCaller>> | null,
    status: "ok" | "error",
    detailSummary: string,
    slot?: AiModelSlot,
  ): void;
  /**
   * v1.3（ADR-073 / AC-R13-06）：前台单篇 `one_time_consent` 单次确认摘要落账——
   * 仅放行当次执行，绝不改写 `ontology.yaml#access_policy`（0 正文，仅文档 ID 引用）。
   */
  appendConsentAudit(documentIds: readonly string[], egress: PolicyEgress): void;
}

/**
 * M9 发现运行审计器（契约 06 §5.2 `ai_audit_logs`，OTel GenAI 字段约定：默认不记
 * 正文，仅脱敏元数据；从 discovery-pipeline 拆出保持单文件 ≤400 行）。保留天数读取
 * 失败不阻断主流程。
 */
export class DiscoveryRunAuditLog implements DiscoveryRunAuditor {
  private readonly store: ReadModelStore;
  private retentionResolver: (() => number) | null = null;

  constructor(store: ReadModelStore) {
    this.store = store;
  }

  setRetentionResolver(resolver: (() => number) | null): void {
    this.retentionResolver = resolver;
  }

  appendLlmAudit(unit: ChunkCallUnit, status: "ok" | "error", detailSummary: string): void {
    const slot = resolveAiModelSlotFromTask("discovery");
    this.store.appendAiAuditLog(
      {
        category: "llm_call",
        operation: "discovery",
        actor: "LocalOwner",
        provider: aiProviderDisplay(slot.base_url),
        request_model: slot.model,
        response_model: "",
        input_tokens: null,
        output_tokens: null,
        finish_reason: "",
        status,
        ref_ids: [unit.documentId],
        detail_summary: detailSummary,
        duration_ms: 0,
      },
      this.retentionDays(),
    );
  }

  appendLlmAuditWithResult(
    unit: ChunkCallUnit,
    result: Awaited<ReturnType<DiscoveryLlmCaller>>,
    status: "ok" | "error",
  ): void {
    this.store.appendAiAuditLog(
      {
        category: "llm_call",
        operation: "discovery",
        actor: "LocalOwner",
        provider: result.provider,
        request_model: result.request_model,
        response_model: result.response_model,
        input_tokens: result.input_tokens,
        output_tokens: result.output_tokens,
        finish_reason: result.finish_reason,
        status,
        ref_ids: [unit.documentId],
        detail_summary: "发现块调用完成",
        duration_ms: result.latency_ms,
      },
      this.retentionDays(),
    );
  }

  appendPiiAudit(status: "ok" | "skipped", documentId: string, detailSummary: string): void {
    this.store.appendAiAuditLog(
      {
        category: "pii_event",
        operation: "discovery",
        actor: "LocalOwner",
        provider: "",
        request_model: "",
        response_model: "",
        input_tokens: null,
        output_tokens: null,
        finish_reason: "",
        status,
        ref_ids: [documentId],
        detail_summary: detailSummary,
        duration_ms: 0,
      },
      this.retentionDays(),
    );
  }

  appendClusteringAudit(
    result: Awaited<ReturnType<DiscoveryLlmCaller>> | null,
    status: "ok" | "error",
    detailSummary: string,
    effectiveSlot?: AiModelSlot,
  ): void {
    const slot = effectiveSlot ?? resolveAiModelSlotFromTask("clustering");
    this.store.appendAiAuditLog(
      {
        category: "llm_call",
        operation: "clustering",
        actor: "LocalOwner",
        provider: result?.provider ?? aiProviderDisplay(slot.base_url),
        request_model: result?.request_model ?? slot.model,
        response_model: result?.response_model ?? "",
        input_tokens: result?.input_tokens ?? null,
        output_tokens: result?.output_tokens ?? null,
        finish_reason: result?.finish_reason ?? "",
        status,
        ref_ids: [],
        detail_summary: detailSummary,
        duration_ms: result?.latency_ms ?? 0,
      },
      this.retentionDays(),
    );
  }

  appendConsentAudit(documentIds: readonly string[], egress: PolicyEgress): void {
    this.store.appendAiAuditLog(
      {
        category: "llm_call",
        operation: "discovery",
        actor: "LocalOwner",
        provider: "",
        request_model: "",
        response_model: "",
        input_tokens: null,
        output_tokens: null,
        finish_reason: "",
        status: "ok",
        ref_ids: [...documentIds],
        detail_summary: `单次确认放行 ${documentIds.length} 篇范围外文档（one_time_consent，${
          egress === "local_loopback" ? "本机回环" : "云端模型"
        }，未改写允许范围策略）`,
        duration_ms: 0,
      },
      this.retentionDays(),
    );
  }

  private retentionDays(): number | undefined {
    try {
      return this.retentionResolver?.();
    } catch {
      return undefined;
    }
  }
}
