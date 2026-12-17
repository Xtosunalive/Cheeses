import type { PiiGuard } from "./pii-guard.js";
import { chunkMarkdownByHeadings, fenceUntrustedDocument } from "./prompt-fence.js";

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

/** 切块（~6000 字保留 L<n>）→ PII 策略守卫（skip / redact）→ 围栏块计划。 */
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
      start_line: chunk.start_line,
    });
    units.push({
      documentId: runtime.document.id,
      chunk: {
        start_line: chunk.start_line,
        end_line: chunk.end_line,
        fed_text: fenced.fenced_text,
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
