import {
  MCP_CONTENT_TRUST_UNTRUSTED,
  MCP_SOURCE_TYPE_USER_NOTE,
  type McpMemoryEvidenceCard,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import {
  type VisibleConceptAnchor,
  buildPassageEvidenceCard,
  mergeMemoryEvidenceCards,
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

describe("memory-gate-pure（v3.15 W1 编排纯函数）", () => {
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

  it("原段归属仅复用落在行区间内的可见概念锚点，不按同文档或关键词推断", () => {
    const anchorsByDoc = new Map<string, VisibleConceptAnchor[]>([
      ["doc-1", [{ concept_id: "c-kafka", concept_name: "Kafka", document_id: "doc-1", line: 3 }]],
    ]);

    expect(
      resolveVisibleConceptAttributionForPassage(
        { document_id: "doc-1", start_line: 2, end_line: 4 },
        anchorsByDoc,
      ),
    ).toEqual({ concept_id: "c-kafka", concept_name: "Kafka" });

    // 同文档第 5 行未落入第 3 行锚点，严禁推断归属
    expect(
      resolveVisibleConceptAttributionForPassage(
        { document_id: "doc-1", start_line: 5, end_line: 5 },
        anchorsByDoc,
      ),
    ).toBeNull();

    const passageStatus = resolvePassageRouteStatus("fts_only", "embedding_not_configured");
    const linked = buildPassageEvidenceCard(
      {
        document_id: "doc-1",
        relative_path: "notes/kafka.md",
        start_line: 3,
        end_line: 3,
        content: "Kafka 第 3 行",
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
        start_line: 5,
        end_line: 5,
        content: "Kafka 第 5 行处理记录",
      },
      passageStatus,
      anchorsByDoc,
    );
    expect(unlinked.concept_id).toBeNull();
    expect(unlinked.concept_name).toBeNull();
  });

  it("按概念优先、原段补充融合，仅对同文档重叠行区间去重而保留同文档独立行原段", () => {
    expect(
      spansOverlapInDocument(
        { document_id: "doc-1", start_line: 3, end_line: 3 },
        { document_id: "doc-1", start_line: 3, end_line: 4 },
      ),
    ).toBe(true);
    expect(
      spansOverlapInDocument(
        { document_id: "doc-1", start_line: 3, end_line: 3 },
        { document_id: "doc-1", start_line: 5, end_line: 5 },
      ),
    ).toBe(false);

    const conceptCard = makeCard({
      recall_route: "concept",
      concept_id: "c-kafka",
      concept_name: "Kafka",
      document_id: "doc-1",
      start_line: 3,
      end_line: 3,
    });
    const overlappingPassage = makeCard({
      recall_route: "passage",
      concept_id: "c-kafka",
      concept_name: "Kafka",
      document_id: "doc-1",
      start_line: 3,
      end_line: 3,
    });
    const distinctLinePassage = makeCard({
      recall_route: "passage",
      concept_id: null,
      concept_name: null,
      document_id: "doc-1",
      start_line: 5,
      end_line: 5,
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
      conceptCards: [conceptCard],
      passageCards: [overlappingPassage, distinctLinePassage, otherDocPassage],
      limit: 2,
      upstreamPassageTruncated: false,
    });

    expect(merged.total).toBe(3);
    expect(merged.truncated).toBe(true);
    expect(merged.items).toHaveLength(2);
    expect(merged.items[0]?.recall_route).toBe("concept");
    expect(merged.items[0]?.start_line).toBe(3);
    expect(merged.items[1]?.recall_route).toBe("passage");
    expect(merged.items[1]?.start_line).toBe(5);
    expect(merged.items[1]?.concept_id).toBeNull();
    expect(merged.items[1]?.concept_name).toBeNull();
  });
});
