import crypto from "node:crypto";
import {
  CheesesError,
  DISCOVERY_PROMPT_VER_LENGTH,
  type DiscoveryChunkCacheKey,
  type DiscoveryJob,
} from "@cheeses/shared";
import type { ReadModelStore } from "../../core/read-model.js";
import {
  DISCOVERY_SYSTEM_PROMPT,
  LLM_SCHEMA_FIELD_KEYS,
  type LlmDiscoveryOutput,
  LlmDiscoveryOutputSchema,
} from "./prompt-fence.js";

/**
 * v3.0 M22 块级派生缓存（`AC-R9-12` / `VAL-16` / 契约 06 §一）：
 * - 主键 `(doc_hash, chunk_index, model_id, prompt_ver)`；
 * - `prompt_ver` 由「内置发现系统提示词常量 + 用户自定义提示词前缀 + 关系类型清单 + 输出 Schema 结构定义」
 *   自动计算 SHA-256 前 12 位，任意变更自动失效，零人工递增；
 * - 命中时直接复用已校验的块级提取输出（LLM 调用 = 0）。
 */

export function computeDiscoveryPromptVer(input: {
  readonly preferencePrefix: string;
  readonly relationTypeLines: readonly string[];
  readonly systemPrompt?: string;
}): string {
  const canonical = JSON.stringify({
    system_prompt: input.systemPrompt ?? DISCOVERY_SYSTEM_PROMPT,
    preference_prefix: input.preferencePrefix.trim(),
    relation_types: [...input.relationTypeLines].sort(),
    schema_fields: LLM_SCHEMA_FIELD_KEYS,
  });
  return crypto
    .createHash("sha256")
    .update(canonical)
    .digest("hex")
    .slice(0, DISCOVERY_PROMPT_VER_LENGTH);
}

export function readCachedChunkOutput(
  store: ReadModelStore,
  key: DiscoveryChunkCacheKey,
): LlmDiscoveryOutput | null {
  const row = store.discoveryJobs?.getChunkCache(key);
  if (!row) {
    return null;
  }
  try {
    const parsed = LlmDiscoveryOutputSchema.safeParse(JSON.parse(row.payload_json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writeCachedChunkOutput(
  store: ReadModelStore,
  key: DiscoveryChunkCacheKey,
  output: LlmDiscoveryOutput,
): void {
  store.discoveryJobs?.upsertChunkCache({
    ...key,
    payload_json: JSON.stringify(output),
    created_at: new Date().toISOString(),
  });
}

export function isRetryableEndpointError(err: unknown): boolean {
  if (err instanceof CheesesError) {
    return (
      err.code === "AI_ENDPOINT_TIMEOUT" ||
      err.code === "AI_ENDPOINT_UNREACHABLE" ||
      err.code === "AI_ENDPOINT_ERROR" ||
      err.code === "RATE_LIMITED"
    );
  }
  return err instanceof Error;
}

export function summarizeDocFailureReason(err: unknown): string {
  if (err instanceof CheesesError) {
    if (err.code === "AI_ENDPOINT_TIMEOUT") return "模型请求超时";
    if (err.code === "AI_ENDPOINT_UNREACHABLE") return "暂时无法连接模型服务";
    if (err.code === "AI_ENDPOINT_ERROR") return "模型返回无法解析的响应";
    return err.message;
  }
  return err instanceof Error && err.message.trim() ? err.message.trim() : "语义发现执行失败";
}

/** 同步单篇发现（POST /api/ai/discovery/run）终态回记，确保文件级红点即时刷新或清退。 */
export function recordSingleDocDiscoveryOutcome(
  store: ReadModelStore,
  params: {
    readonly runId: string;
    readonly documentId: string;
    readonly relativePath: string;
    readonly ok: boolean;
    readonly reason?: string;
  },
): void {
  if (!store.discoveryJobs) return;
  const now = new Date().toISOString();
  const job: DiscoveryJob = {
    job_id: `job_doc_${crypto.randomUUID()}`,
    run_id: params.runId,
    scope: "document",
    document_id: params.documentId,
    status: params.ok ? "completed" : "failed",
    phase: "committing",
    total_docs: 1,
    committed_docs: params.ok ? 1 : 0,
    failed_docs: params.ok ? 0 : 1,
    cached_chunks: 0,
    total_chunks: 0,
    pending_concepts_added: 0,
    clusters_added: 0,
    pending_relations_added: 0,
    pii_redacted_count: 0,
    pii_skipped_count: 0,
    filtered_hallucination_count: 0,
    incomplete_batches: 0,
    doc_errors: params.ok
      ? []
      : [
          {
            document_id: params.documentId,
            relative_path: params.relativePath,
            reason: params.reason ?? "语义发现执行失败",
            failed_at: now,
            attempts: 1,
          },
        ],
    error_message: params.ok ? null : (params.reason ?? "语义发现执行失败"),
    started_at: now,
    updated_at: now,
    finished_at: now,
  };
  store.discoveryJobs.insertJob(job);
}
