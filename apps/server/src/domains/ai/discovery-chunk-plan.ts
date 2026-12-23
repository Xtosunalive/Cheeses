import type { PiiGuard } from "./pii-guard.js";
import { chunkMarkdownByHeadings, fenceUntrustedDocument } from "./prompt-fence.js";

/**
 * v3.7 W5（UI-R9-03 / AC-R9-15）：内置发现历史补料引用（组合根注入 documents 域实现，
 * ai 域只定义结构类型；历史段绝不做当前文档引文核验或关系候选名）。
 */
export interface DiscoveryHistorySupplementRef {
  readonly evidenceId: string;
  readonly shortId: string;
  readonly startLine: number;
  readonly endLine: number;
  /** 已脱敏并围栏的实际发送块（documents 域装配；零落盘零日志）。 */
  readonly referenceBlock: string;
}

export type DiscoveryHistorySupplementProvider = (input: {
  readonly documentId: string;
  readonly chunkText: string;
  readonly chunkStartLine: number;
}) => Promise<DiscoveryHistorySupplementRef | null>;

/**
 * 运行轮补料解析器（直接管线与后台作业共用）：整轮（跨文档跨块）只允许一个短编号
 * 映射——本轮首个命中生效，其后一律返回 null；计划期顺序解析，首块命中即确定。
 */
export function oncePerRunSupplementProvider(
  provider: DiscoveryHistorySupplementProvider,
): DiscoveryHistorySupplementProvider {
  let assigned = false;
  return async (input) => {
    if (assigned) return null;
    const resolved = await provider(input);
    if (resolved) assigned = true;
    return resolved;
  };
}

/**
 * v3.7 W5 补料服务（组合根注入 documents 域实现）：resolve 计划期资格判定与装配；
 * recheck 每次**实际调用前/返回后/采纳前**重查（许可、策略、读者、源与段落），返回
 * 重新脱敏的最新出站块；任一失效返回 null → 携带补料的调用**终止任务段**（旧响应与
 * 一切重试不可再用），无重核器时携带补料的单元一律不得发送（fail-closed）。
 */
export interface DiscoveryHistorySupplementService {
  readonly resolve: DiscoveryHistorySupplementProvider;
  readonly recheck: (
    supplement: DiscoveryHistorySupplementRef,
  ) => Promise<DiscoveryHistorySupplementRef | null>;
  /**
   * 本轮历史资格指纹（水位判定用）：文档具备补料资格时返回授权状态指纹（许可代次 +
   * 失效计数 + 库代次 + 模型/隐私策略），否则 null。指纹一致的水位照常复用缓存，
   * 授权状态变化后回流一次，绝不因资格存在而每轮全库重跑。
   */
  readonly historyWatermarkFor?: (documentId: string) => string | null;
}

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
  /**
   * v3.7 W5：历史补料（独立不可信资料段，已单独脱敏；发送/重试前经 historyRecheck
   * 重查，携带补料的请求旁路块级派生缓存读写——旧分块缓存不得证明本次已核）。
   */
  readonly historyReferenceBlock?: string;
  readonly historySupplement?: DiscoveryHistorySupplementRef;
}

export interface DocumentProcessPlan {
  readonly documentId: string;
  readonly contentHash: string;
  readonly units: readonly ChunkCallUnit[];
  readonly piiRedactedCount: number;
  /**
   * v3.7 W5：完成水位携带本次历史资格指纹（具备补料资格的文档）——授权状态变化后
   * 自动回流一次，资格不变时缓存照常复用；无补料任务省略（既有水位语义零变化）。
   */
  readonly historyWatermarkHash?: string;
}

/** 切块（~6000 字保留 L<n>）→ PII 策略守卫（skip / redact）→ 围栏块计划。 */
export function planDocumentChunks(
  runtime: {
    document: { id: string; relative_path: string; content_hash: string; title: string };
    content_markdown?: string;
  },
  endpointBaseUrl: string,
  piiGuard: PiiGuard,
  grounding?: {
    readonly resolveForChunk: (chunkText: string) => string;
    /**
     * v3.7 W5：本块历史补料（同步查询；异步预解析后的结果由调用方按 chunkStartLine
     * 预先装配，单任务最多一段，找不到省略）。
     */
    readonly resolveHistory?: (input: {
      readonly documentId: string;
      readonly chunkText: string;
      readonly chunkStartLine: number;
    }) => DiscoveryHistorySupplementRef | null;
  },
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
    const historySupplement = grounding?.resolveHistory
      ? grounding.resolveHistory({
          documentId: runtime.document.id,
          chunkText: chunk.text,
          chunkStartLine: chunk.start_line,
        })
      : null;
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
      ...(historySupplement
        ? {
            historyReferenceBlock: historySupplement.referenceBlock,
            historySupplement,
          }
        : {}),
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
