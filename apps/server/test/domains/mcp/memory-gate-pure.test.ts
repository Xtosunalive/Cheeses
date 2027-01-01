import {
  MCP_CONTENT_TRUST_UNTRUSTED,
  MCP_SOURCE_TYPE_USER_NOTE,
  type McpMemoryEvidenceCard,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import {
  type MemoryEvidenceCardCandidate,
  type VisibleConceptAnchor,
  buildPassageEvidenceCard,
  formatMemoryAuditSummary,
  mergeMemoryEvidenceCards,
  parseEvidenceLineSpan,
  resolveOverallMemoryStatus,
  resolvePassageRouteStatus,
  resolveVisibleConceptAttributionForPassage,
  spansOverlapInDocument,
} from "../../../src/domains/mcp/memory-gate-pure.js";

function makeCard(
  overrides: Partial<McpMemoryEvidenceCard> &
    Pick<
      McpMemoryEvidenceCard,
      "recall_route" | "concept_id" | "concept_name" | "document_id" | "start_line" | "end_line"
    >,
): McpMemoryEvidenceCard {
  return {
    relative_path: `notes/${overrides.document_id}.md`,
    locator:
      overrides.end_line > overrides.start_line
        ? `L${overrides.start_line}-L${overrides.end_line}`
        : `L${overrides.start_line}`,
    excerpt: `excerpt-${overrides.document_id}-${overrides.start_line}`,
    truncated: false,
    freshness: "fresh",
    retrieval_status: "exact",
    degraded_reason: null,
    content_trust: MCP_CONTENT_TRUST_UNTRUSTED,
    source_type: MCP_SOURCE_TYPE_USER_NOTE,
    ...overrides,
  };
}

function makeConceptCandidate(
  card: McpMemoryEvidenceCard,
  dedupable = card.freshness === "fresh",
): MemoryEvidenceCardCandidate {
  return {
    card,
    dedupSpan: dedupable
      ? {
          document_id: card.document_id,
          start_line: card.start_line,
          end_line: card.end_line,
        }
      : null,
  };
}

describe("memory-gate-pure（v3.15 W1 编排纯函数）", () => {
  it("准确解析单行与区间定位器，优先消费 resolvedLocator，拒绝倒挂与非行号定位", () => {
    expect(parseEvidenceLineSpan("L3")).toEqual({ start_line: 3, end_line: 3 });
    expect(parseEvidenceLineSpan("12")).toEqual({ start_line: 12, end_line: 12 });
    expect(parseEvidenceLineSpan("L3-L5")).toEqual({ start_line: 3, end_line: 5 });
    expect(parseEvidenceLineSpan("3-5")).toEqual({ start_line: 3, end_line: 5 });
    expect(parseEvidenceLineSpan("L3–L5")).toEqual({ start_line: 3, end_line: 5 });
    expect(parseEvidenceLineSpan("L3", "L5")).toEqual({ start_line: 5, end_line: 5 });
    expect(parseEvidenceLineSpan("L3-L5", "L7-L9")).toEqual({ start_line: 7, end_line: 9 });
    expect(parseEvidenceLineSpan("L5-L3")).toBeNull();
    expect(parseEvidenceLineSpan("L0")).toBeNull();
    expect(parseEvidenceLineSpan("#section-1")).toBeNull();
  });

  it("审计摘要输出纯中文状态与降级原因，零英文下划线枚举码", () => {
    const exact = formatMemoryAuditSummary({
      querySnippet: "P18",
      returnedCount: 1,
      totalCount: 1,
      retrievalStatus: "exact",
      degradedReason: null,
    });
    expect(exact).toBe("关键词「P18」，返回 1/1 条证据卡（精准）");

    const hybrid = formatMemoryAuditSummary({
      querySnippet: "消费者积压",
      returnedCount: 2,
      totalCount: 3,
      retrievalStatus: "exact_and_semantic",
      degradedReason: null,
    });
    expect(hybrid).toContain("精准+语义");
    expect(hybrid).not.toMatch(/[a-z]+_[a-z]+/);

    const degraded = formatMemoryAuditSummary({
      querySnippet: "Kafka",
      returnedCount: 2,
      totalCount: 2,
      retrievalStatus: "degraded",
      degradedReason: "embedding_not_configured",
    });
    expect(degraded).toContain("已降级");
    expect(degraded).toContain("未配置向量模型");
    expect(degraded).not.toContain("embedding_not_configured");
    expect(degraded).not.toContain("degraded");
  });

  it("准确映射原段路由的精准 / 精准+语义 / 降级状态且不掩盖降级原因", () => {
    const exact = resolvePassageRouteStatus("exact_fts", undefined);
    expect(exact).toEqual({
      recall_route: "passage",
      retrieval_status: "exact",
      degraded_reason: null,
    });

    const hybrid = resolvePassageRouteStatus("hybrid_semantic", undefined);
    expect(hybrid).toEqual({
      recall_route: "passage",
      retrieval_status: "exact_and_semantic",
      degraded_reason: null,
    });

    const degraded = resolvePassageRouteStatus("fts_only", "embedding_endpoint_unreachable");
    expect(degraded).toEqual({
      recall_route: "passage",
      retrieval_status: "degraded",
      degraded_reason: "embedding_endpoint_unreachable",
    });
    expect(resolveOverallMemoryStatus(degraded)).toEqual({
      retrieval_status: "degraded",
      degraded_reason: "embedding_endpoint_unreachable",
    });
  });

  it("原段归属支持单行与区间锚点相交复用，且绝不按同文档或关键词推断", () => {
    const anchorsByDoc = new Map<string, VisibleConceptAnchor[]>([
      [
        "doc-1",
        [
          {
            concept_id: "c-kafka",
            concept_name: "Kafka",
            document_id: "doc-1",
            start_line: 3,
            end_line: 5,
          },
        ],
      ],
    ]);

    expect(
      resolveVisibleConceptAttributionForPassage(
        { document_id: "doc-1", start_line: 4, end_line: 6 },
        anchorsByDoc,
      ),
    ).toEqual({ concept_id: "c-kafka", concept_name: "Kafka" });

    // 同文档第 6 行未落入第 3-5 行锚点，严禁推断归属
    expect(
      resolveVisibleConceptAttributionForPassage(
        { document_id: "doc-1", start_line: 6, end_line: 7 },
        anchorsByDoc,
      ),
    ).toBeNull();

    const passageStatus = resolvePassageRouteStatus("fts_only", "embedding_not_configured");
    const linked = buildPassageEvidenceCard(
      {
        document_id: "doc-1",
        relative_path: "notes/kafka.md",
        start_line: 4,
        end_line: 5,
        content: "Kafka 第 4-5 行",
      },
      passageStatus,
      anchorsByDoc,
    );
    expect(linked.concept_id).toBe("c-kafka");
    expect(linked.concept_name).toBe("Kafka");
    expect(linked.retrieval_status).toBe("degraded");
    expect(linked.degraded_reason).toBe("embedding_not_configured");

    const unlinked = buildPassageEvidenceCard(
      {
        document_id: "doc-1",
        relative_path: "notes/kafka.md",
        start_line: 6,
        end_line: 6,
        content: "Kafka 第 6 行处理记录",
      },
      passageStatus,
      anchorsByDoc,
    );
    expect(unlinked.concept_id).toBeNull();
    expect(unlinked.concept_name).toBeNull();
  });

  it("按概念优先、原段补充融合，仅对 fresh 有效行区间去重；source_changed 与非行号定位不吞现行原段也不互相折叠", () => {
    expect(
      spansOverlapInDocument(
        { document_id: "doc-1", start_line: 3, end_line: 5 },
        { document_id: "doc-1", start_line: 4, end_line: 6 },
      ),
    ).toBe(true);
    expect(
      spansOverlapInDocument(
        { document_id: "doc-1", start_line: 3, end_line: 5 },
        { document_id: "doc-1", start_line: 6, end_line: 7 },
      ),
    ).toBe(false);

    const conceptCard = makeCard({
      recall_route: "concept",
      concept_id: "c-kafka",
      concept_name: "Kafka",
      document_id: "doc-1",
      start_line: 3,
      end_line: 5,
    });
    const overlappingPassage = makeCard({
      recall_route: "passage",
      concept_id: "c-kafka",
      concept_name: "Kafka",
      document_id: "doc-1",
      start_line: 4,
      end_line: 4,
    });
    const distinctLinePassage = makeCard({
      recall_route: "passage",
      concept_id: null,
      concept_name: null,
      document_id: "doc-1",
      start_line: 6,
      end_line: 6,
    });
    const otherDocPassage = makeCard({
      recall_route: "passage",
      concept_id: null,
      concept_name: null,
      document_id: "doc-2",
      start_line: 1,
      end_line: 2,
    });

    const merged = mergeMemoryEvidenceCards({
      conceptCards: [makeConceptCandidate(conceptCard, true)],
      passageCards: [overlappingPassage, distinctLinePassage, otherDocPassage],
      limit: 2,
      upstreamPassageTruncated: false,
    });

    expect(merged.total).toBe(3);
    expect(merged.truncated).toBe(true);
    expect(merged.items).toHaveLength(2);
    expect(merged.items[0]?.recall_route).toBe("concept");
    expect(merged.items[0]?.start_line).toBe(3);
    expect(merged.items[0]?.end_line).toBe(5);
    expect(merged.items[1]?.recall_route).toBe("passage");
    expect(merged.items[1]?.start_line).toBe(6);
    expect(merged.items[1]?.concept_id).toBeNull();
    expect(merged.items[1]?.concept_name).toBeNull();

    // source_changed 过期概念卡与非行号定位（dedupSpan=null）：不得误吞当前文档原段，也不得互相折叠
    const staleConcept = makeCard({
      recall_route: "concept",
      concept_id: "c-stale",
      concept_name: "旧概念",
      document_id: "doc-3",
      start_line: 3,
      end_line: 3,
      freshness: "source_changed",
    });
    const nonLineA = makeCard({
      recall_route: "concept",
      concept_id: "c-heading",
      concept_name: "章节锚点",
      document_id: "doc-3",
      locator: "#sec-a",
      start_line: 1,
      end_line: 1,
    });
    const nonLineB = makeCard({
      recall_route: "concept",
      concept_id: "c-heading",
      concept_name: "章节锚点",
      document_id: "doc-3",
      locator: "#sec-b",
      start_line: 1,
      end_line: 1,
    });
    const livePassageAtL1 = makeCard({
      recall_route: "passage",
      concept_id: null,
      concept_name: null,
      document_id: "doc-3",
      start_line: 1,
      end_line: 1,
    });
    const livePassageAtL3 = makeCard({
      recall_route: "passage",
      concept_id: null,
      concept_name: null,
      document_id: "doc-3",
      start_line: 3,
      end_line: 3,
    });

    const nonBlockingMerged = mergeMemoryEvidenceCards({
      conceptCards: [
        makeConceptCandidate(staleConcept, false),
        makeConceptCandidate(nonLineA, false),
        makeConceptCandidate(nonLineB, false),
      ],
      passageCards: [livePassageAtL1, livePassageAtL3],
      limit: 10,
      upstreamPassageTruncated: false,
    });
    expect(nonBlockingMerged.total).toBe(5);
    expect(nonBlockingMerged.items).toHaveLength(5);
    expect(nonBlockingMerged.items.filter((c) => c.recall_route === "passage")).toHaveLength(2);
  });
});
