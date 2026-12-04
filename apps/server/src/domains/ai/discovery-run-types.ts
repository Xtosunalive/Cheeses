import { CheesesError, type DiscoveryRunRequest } from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import { matchesDomainDirPrefix } from "../ontology/index.js";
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
  };
}

export function planDocumentChunks(
  runtime: {
    document: { id: string; relative_path: string; content_hash: string; title: string };
    content_markdown?: string;
  },
  endpointBaseUrl: string,
  piiGuard: PiiGuard,
): { skipped: true; piiHitSummary: string } | { skipped: false; plan: DocumentProcessPlan | null } {
  const chunks = chunkMarkdownByHeadings(runtime.content_markdown ?? "");
  const units: ChunkCallUnit[] = [];
  let redactedTotal = 0;
  let hitSummary = "";
  for (const chunk of chunks) {
    // 围栏前先按策略守卫（skip 命中 → 整篇 0 出网；redact → 占位符替换后出域）
    const decision = piiGuard.guard(chunk.text, endpointBaseUrl);
    if (decision.action === "skip") {
      return { skipped: true, piiHitSummary: decision.hit_summary };
    }
    const fenced = fenceUntrustedDocument({
      content: decision.text,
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
        verify_text: decision.text,
      },
      restoreMap: decision.restore_map,
    });
    if (decision.action === "redact") {
      redactedTotal += decision.hit_count;
      hitSummary = decision.hit_summary;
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
 * 授权硬门（契约 01 R9 / AC-R9-01）：document/directory 显式范围 Fail-Closed
 * （任一未授权 → 403 全单拒绝，0 出网）；incremental_authorized 天然仅处理授权文档
 * （未授权静默跳过，不存在混入拦截面）。
 */
export function resolveAuthorizedScopeDocuments(
  store: Pick<ReadModelStore, "getOntology" | "getDocumentById" | "listDocuments">,
  input: DiscoveryRunRequest,
): RuntimeDocument[] {
  const ignorePaths = store.getOntology().ignore_paths;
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
    const activeDocs = store.listDocuments().filter(isActive);
    if (input.scope === "directory") {
      const prefix = (input.dir_path ?? "").trim();
      if (prefix.length === 0) {
        throw new CheesesError(422, "VALIDATION_ERROR", "目录发现必须指定 dir_path。");
      }
      documents = activeDocs.filter((doc) =>
        matchesDomainDirPrefix(doc.document.relative_path, prefix),
      );
    } else {
      documents = activeDocs;
    }
  }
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
  return documents;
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
    errorMessage:
      errorMessage ??
      (totals.failedBatches > 0 ? `${totals.failedBatches} 个批次结构化校验失败已整批作废` : null),
    finishedAt: new Date().toISOString(),
  });
}

/** 运行响应组装（编排侧纯函数）。 */
export function buildDiscoveryResponse(
  runId: string,
  status: "completed" | "failed" | "skipped_pii",
  totals: RunTotals,
): {
  run_id: string;
  status: "completed" | "failed" | "skipped_pii";
  processed_docs: number;
  pending_concepts_added: number;
  clusters_added: number;
  pending_relations_added: number;
  pii_redacted_count: number;
  pii_skipped_count: number;
  filtered_hallucination_count: number;
} {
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
  };
}
