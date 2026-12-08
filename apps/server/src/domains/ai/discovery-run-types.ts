import { CheesesError, type DiscoveryRunRequest, type DiscoveryRunResponse } from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import { type PolicyEgress, evaluatePolicy } from "../../core/policy.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import type { PiiGuard } from "./pii-guard.js";
import { chunkMarkdownByHeadings, fenceUntrustedDocument } from "./prompt-fence.js";

/**
 * M9 发现运行共享类型与「文档 → 出域块计划」纯编排（ADR-052；从 discovery-pipeline
 * 拆出保持单文件 ≤400 行）：切块（~6000 字保留 L<n>）→ PII 策略守卫（skip 命中整篇
 * 跳过 0 出网 / redact 占位符替换出域）→ 围栏块计划。
 */

export interface ChunkCallUnit {
  readonly documentId: string;
  readonly chunk: {
    readonly start_line: number;
    readonly end_line: number;
    readonly fed_text: string;
    readonly verify_text: string;
  };
  /** v1.4（ADR-085）：与本块共用同一 PiiGuard 轮次的只读本机概念参考词表（0 命中时为空串）。 */
  readonly groundingReferenceBlock: string;
  readonly restoreMap: ReadonlyArray<{ readonly placeholder: string; readonly original: string }>;
}

export interface DocumentProcessPlan {
  readonly documentId: string;
  readonly contentHash: string;
  readonly units: readonly ChunkCallUnit[];
  readonly piiRedactedCount: number;
}

export interface RunTotals {
  processed: number;
  pendingAdded: number;
  clustersAdded: number;
  pendingRelationsAdded: number;
  piiRedacted: number;
  piiSkipped: number;
  filtered: number;
  failedBatches: number;
  /** M18 / ADR-093：正常未闭合经确定性补齐后重过硬门成功的批次数。 */
  repairedBatches: number;
  /** M18 / ADR-093：截断缩量重试仍截断被诚实作废的批次数（完成水位不推进）。 */
  truncatedBatches: number;
}

export function emptyRunTotals(): RunTotals {
  return {
    processed: 0,
    pendingAdded: 0,
    clustersAdded: 0,
    pendingRelationsAdded: 0,
    piiRedacted: 0,
    piiSkipped: 0,
    filtered: 0,
    failedBatches: 0,
    repairedBatches: 0,
    truncatedBatches: 0,
  };
}

/** `incomplete_batches` = 补齐批次 + 截断作废批次（ADR-093，0 也显式产出）。 */
function countIncompleteBatches(totals: RunTotals): number {
  return totals.repairedBatches + totals.truncatedBatches;
}

export function planDocumentChunks(
  runtime: {
    document: { id: string; relative_path: string; content_hash: string; title: string };
    content_markdown?: string;
  },
  endpointBaseUrl: string,
  piiGuard: PiiGuard,
  grounding?: { readonly resolveForChunk: (chunkText: string) => string },
): { skipped: true; piiHitSummary: string } | { skipped: false; plan: DocumentProcessPlan | null } {
  const chunks = chunkMarkdownByHeadings(runtime.content_markdown ?? "");
  const units: ChunkCallUnit[] = [];
  let redactedTotal = 0;
  let hitSummary = "";
  for (const chunk of chunks) {
    // v1.4（ADR-085）：参考概念词表与当前切块合并过同一轮 PiiGuard（共享单调占位符空间，
    // 绝不撞号串值）；若仅参考词表在 skip_document 模式命中敏感项，剔除参考块而不误杀干净文档。
    const rawGrounding = grounding ? grounding.resolveForChunk(chunk.text).trim() : "";
    let guardedGrounding = "";
    let guardedChunkText: string;
    let restoreMap: ReadonlyArray<{ readonly placeholder: string; readonly original: string }>;
    let redactedCount = 0;
    let chunkHitSummary = "";

    if (rawGrounding.length > 0) {
      const separator = `\n<<<GROUNDING_SEG_${crypto.randomUUID().slice(0, 8)}>>>\n`;
      const combinedDecision = piiGuard.guard(
        `${rawGrounding}${separator}${chunk.text}`,
        endpointBaseUrl,
      );
      if (combinedDecision.action === "skip") {
        // 核验是否原文自身命中 skip：原文命中则整篇 0 出网，仅参考词表命中则丢弃参考块放行干净原文
        const chunkOnlyDecision = piiGuard.guard(chunk.text, endpointBaseUrl);
        if (chunkOnlyDecision.action === "skip") {
          return { skipped: true, piiHitSummary: chunkOnlyDecision.hit_summary };
        }
        guardedGrounding = "";
        guardedChunkText = chunkOnlyDecision.text;
        restoreMap = chunkOnlyDecision.restore_map;
        if (chunkOnlyDecision.action === "redact") {
          redactedCount = chunkOnlyDecision.hit_count;
          chunkHitSummary = chunkOnlyDecision.hit_summary;
        }
      } else {
        const splitIdx = combinedDecision.text.indexOf(separator);
        if (splitIdx !== -1) {
          guardedGrounding = combinedDecision.text.slice(0, splitIdx);
          guardedChunkText = combinedDecision.text.slice(splitIdx + separator.length);
          restoreMap = combinedDecision.restore_map;
          if (combinedDecision.action === "redact") {
            redactedCount = combinedDecision.hit_count;
            chunkHitSummary = combinedDecision.hit_summary;
          }
        } else {
          // 防御：自定义正则若跨分隔符命中，丢弃参考块并回退仅对正文单独守卫，确保参考块绝不混入 verify_text
          const fallback = piiGuard.guard(chunk.text, endpointBaseUrl);
          if (fallback.action === "skip") {
            return { skipped: true, piiHitSummary: fallback.hit_summary };
          }
          guardedGrounding = "";
          guardedChunkText = fallback.text;
          restoreMap = fallback.restore_map;
          if (fallback.action === "redact") {
            redactedCount = fallback.hit_count;
            chunkHitSummary = fallback.hit_summary;
          }
        }
      }
    } else {
      // 围栏前先按策略守卫（skip 命中 → 整篇 0 出网；redact → 占位符替换后出域）
      const decision = piiGuard.guard(chunk.text, endpointBaseUrl);
      if (decision.action === "skip") {
        return { skipped: true, piiHitSummary: decision.hit_summary };
      }
      guardedChunkText = decision.text;
      restoreMap = decision.restore_map;
      if (decision.action === "redact") {
        redactedCount = decision.hit_count;
        chunkHitSummary = decision.hit_summary;
      }
    }

    const fenced = fenceUntrustedDocument({
      content: guardedChunkText,
      document_label: `笔记《${runtime.document.title}》`,
      // 块起始绝对行号：多块文档第 2 块起的 L 前缀即真实行号（VAL-08 区间门一致）
      start_line: chunk.start_line,
    });
    units.push({
      documentId: runtime.document.id,
      chunk: {
        start_line: chunk.start_line,
        end_line: chunk.end_line,
        fed_text: fenced.fenced_text,
        // VAL-08 核验基准仅含本块正文（绝不含参考词表），防止模型借参考块伪造来源摘录
        verify_text: guardedChunkText,
      },
      groundingReferenceBlock: guardedGrounding,
      restoreMap,
    });
    if (redactedCount > 0) {
      redactedTotal += redactedCount;
      hitSummary = chunkHitSummary;
    }
  }
  return units.length === 0
    ? { skipped: false, plan: null }
    : {
        skipped: false,
        plan: {
          documentId: runtime.document.id,
          contentHash: runtime.document.content_hash,
          units,
          piiRedactedCount: redactedTotal,
        },
      };
}

/**
 * 范围解析（document/directory/incremental_authorized；拉黑冻结与缺失文档剔除）+
 * 统一策略裁决（v1.3 ADR-073：全部经 `core/policy.evaluatePolicy`）：
 * - document / directory（前台单篇/目录）：`ai.interactive` 通道——白名单或本机回环直通；
 *   范围外非黑名单在未带 `one_time_consent` 时抛 `403 AI_CONSENT_REQUIRED`（0 出网），
 *   带 `true` 放行当次并回传已确认文档清单（供审计落账）；黑名单硬拦截 403；
 * - incremental_authorized（后台增量）：`ai.batch_compile` 通道——经 `core/policy`
 *   按当前模型出网口径（`cloud_api` 严守白名单 / `local_loopback` 免云端白名单仅守黑名单）
 *   裁决 allow 才参与，范围外静默剔除（后台任务绝不弹确认，不存在混入拦截面）。
 */
export function resolveAuthorizedScopeDocuments(
  store: Pick<
    ReadModelStore,
    "getOntology" | "getAccessPolicyState" | "getDocumentById" | "listDocuments"
  >,
  input: DiscoveryRunRequest,
  options: { readonly egress: PolicyEgress },
): { readonly documents: RuntimeDocument[]; readonly consentedDocIds: readonly string[] } {
  const ignorePaths = store.getOntology().ignore_paths;
  const ignorePrefixes = ignorePaths.map((entry) => entry.path_prefix);
  const isActive = (doc: {
    document: { excluded_by_blacklist: boolean; relative_path: string };
  }): boolean =>
    !doc.document.excluded_by_blacklist &&
    !isBlacklistedRelPath(doc.document.relative_path, ignorePaths);
  let documents: RuntimeDocument[];
  if (input.scope === "document") {
    if (!input.document_id) {
      throw new CheesesError(422, "VALIDATION_ERROR", "单篇发现必须指定 document_id。");
    }
    const doc = store.getDocumentById(input.document_id);
    if (!doc || !isActive(doc)) {
      throw new CheesesError(404, "NOT_FOUND", "未找到对应文档，请刷新文档库后重试。");
    }
    documents = [doc];
  } else {
    documents = store.listDocuments().filter(isActive);
  }

  const { access_policy: accessPolicy } = store.getAccessPolicyState();
  const facts = { access_policy: accessPolicy, ignore_path_prefixes: ignorePrefixes };

  if (input.scope === "incremental_authorized") {
    // 后台语义编译通道：统一走 core/policy 的 ai.batch_compile（云端严守白名单，本机回环免白名单仅守黑名单），零确认零弹窗
    return {
      documents: documents.filter(
        (doc) =>
          evaluatePolicy(
            { kind: "local_owner" },
            "ai.batch_compile",
            {
              kind: "document",
              document_id: doc.document.id,
              relative_path: doc.document.relative_path,
            },
            options.egress,
            facts,
          ).decision === "allow",
      ),
      consentedDocIds: [],
    };
  }

  const admitted: RuntimeDocument[] = [];
  const consentedDocIds: string[] = [];
  for (const doc of documents) {
    const decision = evaluatePolicy(
      { kind: "local_owner" },
      "ai.interactive",
      {
        kind: "document",
        document_id: doc.document.id,
        relative_path: doc.document.relative_path,
      },
      options.egress,
      facts,
    );
    if (decision.decision === "allow") {
      admitted.push(doc);
      continue;
    }
    if (decision.decision === "confirm") {
      if (input.one_time_consent === true) {
        admitted.push(doc);
        consentedDocIds.push(doc.document.id);
        continue;
      }
      throw new CheesesError(
        403,
        "AI_CONSENT_REQUIRED",
        "目标文档尚未加入「语义编译 → 允许范围」，需要你确认后才能发送至云端模型分析（本次未发出任何内容）。",
        {
          details: [{ field: "one_time_consent", message: doc.document.relative_path }],
          remediation: decision.remediation,
        },
      );
    }
    throw new CheesesError(
      403,
      "AI_SCOPE_FORBIDDEN",
      "目标文档位于已排除目录（黑名单），已按安全边界硬拦截本次发现（不会发往云端）。",
      {
        details: [{ field: "scope", message: doc.document.relative_path }],
        remediation: decision.remediation,
      },
    );
  }
  return { documents: admitted, consentedDocIds };
}

/** 运行收尾：写 ai_runs 终态（水位合并语义由编排侧决定传入的 doc_hashes）。 */
export function finishDiscoveryRun(
  store: {
    updateAiRunStatus(
      runId: string,
      patch: {
        readonly status: "completed" | "failed" | "skipped_pii";
        readonly scopeDocIds?: readonly string[];
        readonly docHashes?: Readonly<Record<string, string>>;
        readonly piiRedactedCount?: number;
        readonly piiSkippedCount?: number;
        readonly filteredHallucinationCount?: number;
        readonly errorMessage?: string | null;
        readonly finishedAt?: string | null;
      },
    ): void;
  },
  runId: string,
  status: "completed" | "failed" | "skipped_pii",
  totals: RunTotals,
  processedIds: readonly string[],
  processedHash: Record<string, string>,
  errorMessage?: string,
): void {
  store.updateAiRunStatus(runId, {
    status,
    scopeDocIds: processedIds,
    docHashes: processedHash,
    piiRedactedCount: totals.piiRedacted,
    piiSkippedCount: totals.piiSkipped,
    filteredHallucinationCount: totals.filtered,
    errorMessage: errorMessage ?? buildRunErrorMessage(totals),
    finishedAt: new Date().toISOString(),
  });
}

/** 运行错误摘要（M18：截断作废与补齐均审计可见、不静默）。 */
function buildRunErrorMessage(totals: RunTotals): string | null {
  const parts: string[] = [];
  if (totals.failedBatches > 0) {
    parts.push(`${totals.failedBatches} 个批次结构化校验失败已整批作废`);
  }
  if (totals.truncatedBatches > 0) {
    parts.push(
      `${totals.truncatedBatches} 个批次输出持续截断已诚实作废（相关文档完成水位未推进，已记 truncated 水位防重复白烧 Token）`,
    );
  }
  if (totals.repairedBatches > 0) {
    parts.push(`${totals.repairedBatches} 个批次正常未闭合经补齐后重过硬门`);
  }
  return parts.length > 0 ? parts.join("；") : null;
}

/** 运行响应组装（编排侧纯函数；M18 起恒显式产出 `incomplete_batches`）。 */
export function buildDiscoveryResponse(
  runId: string,
  status: "completed" | "failed" | "skipped_pii",
  totals: RunTotals,
): DiscoveryRunResponse {
  return {
    run_id: runId,
    status,
    processed_docs: totals.processed,
    pending_concepts_added: totals.pendingAdded,
    clusters_added: totals.clustersAdded,
    pending_relations_added: totals.pendingRelationsAdded,
    pii_redacted_count: totals.piiRedacted,
    pii_skipped_count: totals.piiSkipped,
    filtered_hallucination_count: totals.filtered,
    incomplete_batches: countIncompleteBatches(totals),
  };
}
