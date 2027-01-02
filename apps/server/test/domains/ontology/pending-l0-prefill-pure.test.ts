import { type EvidenceWithStatus, MAX_SUMMARY_LENGTH } from "@cheeses/shared";
import { describe, expect, it, vi } from "vitest";
import {
  parseEvidenceStartLine,
  resolveReadOnlyPendingDraftSummary,
} from "../../../src/domains/ontology/pending-l0-prefill-pure.js";

function makeEvidence(overrides: Partial<EvidenceWithStatus> = {}): EvidenceWithStatus {
  return {
    document_id: "doc-1",
    content_hash: "sha256-test",
    relative_path: "notes/a.md",
    locator: "L10",
    excerpt: "示例摘录",
    source_exists: true,
    can_open_source: true,
    ...overrides,
  };
}

describe("pending-l0-prefill-pure", () => {
  it("parses valid 1-based start line numbers across repo locator formats", () => {
    expect(parseEvidenceStartLine("L12")).toBe(12);
    expect(parseEvidenceStartLine("l12")).toBe(12);
    expect(parseEvidenceStartLine("L12-L20")).toBe(12);
    expect(parseEvidenceStartLine("L12-20")).toBe(12);
    expect(parseEvidenceStartLine("12")).toBe(12);
    expect(parseEvidenceStartLine("12-20")).toBe(12);
    expect(parseEvidenceStartLine("  L5  ")).toBe(5);
    expect(parseEvidenceStartLine("L0")).toBeNull();
    expect(parseEvidenceStartLine("0")).toBeNull();
    expect(parseEvidenceStartLine("-3")).toBeNull();
    expect(parseEvidenceStartLine("")).toBeNull();
    expect(parseEvidenceStartLine("section-1")).toBeNull();
  });

  it("never overwrites an existing non-empty draft_summary and skips lookupL0", () => {
    const lookupL0 = vi.fn(() => "新的 L0 摘要");
    const result = resolveReadOnlyPendingDraftSummary({
      existingDraftSummary: "  已有草稿摘要  ",
      enrichedEvidence: [makeEvidence()],
      lookupL0,
    });
    expect(result).toBe("  已有草稿摘要  ");
    expect(lookupL0).not.toHaveBeenCalled();
  });

  it("skips invisible or missing-source evidence and uses only the first visible one", () => {
    const lookupL0 = vi.fn((docId: string, lineNo: number) => `L0:${docId}:${lineNo}`);
    const result = resolveReadOnlyPendingDraftSummary({
      existingDraftSummary: "   ",
      enrichedEvidence: [
        makeEvidence({ document_id: "doc-hidden", locator: "L3", can_open_source: false }),
        makeEvidence({ document_id: "doc-missing", locator: "L4", source_exists: false }),
        makeEvidence({ document_id: "doc-bad-loc", locator: "invalid", can_open_source: true }),
        makeEvidence({ document_id: "doc-visible-1", locator: "L15-L22" }),
        makeEvidence({ document_id: "doc-visible-2", locator: "L30" }),
      ],
      lookupL0,
    });
    expect(result).toBe("L0:doc-visible-1:15");
    expect(lookupL0).toHaveBeenCalledTimes(1);
    expect(lookupL0).toHaveBeenCalledWith("doc-visible-1", 15);
  });

  it("falls back to first sentence when lookupL0 is absent or unready, and returns undefined for empty excerpts or invisible evidence", () => {
    const lookupNull = vi.fn(() => null);
    expect(
      resolveReadOnlyPendingDraftSummary({
        enrichedEvidence: [makeEvidence({ can_open_source: false })],
        lookupL0: lookupNull,
      }),
    ).toBeUndefined();
    expect(lookupNull).not.toHaveBeenCalled();

    expect(
      resolveReadOnlyPendingDraftSummary({
        enrichedEvidence: [
          makeEvidence({
            excerpt: "- **并发控制**用于保障一致性。第二句不应拼入。",
          }),
        ],
        lookupL0: lookupNull,
      }),
    ).toBe("并发控制用于保障一致性。");
    expect(lookupNull).toHaveBeenCalledTimes(1);

    expect(
      resolveReadOnlyPendingDraftSummary({
        enrichedEvidence: [makeEvidence({ excerpt: "   " })],
        lookupL0: () => "   ",
      }),
    ).toBeUndefined();

    expect(
      resolveReadOnlyPendingDraftSummary({
        enrichedEvidence: [makeEvidence({ excerpt: "无模型时只提取第一句。后续句子跳过。" })],
      }),
    ).toBe("无模型时只提取第一句。");
  });

  it("skips evidence excluded by isEvidenceExcluded for both L0 lookup and first-sentence fallback", () => {
    const lookupL0 = vi.fn((docId: string, lineNo: number) => `L0:${docId}:${lineNo}`);
    const result = resolveReadOnlyPendingDraftSummary({
      enrichedEvidence: [
        makeEvidence({
          document_id: "doc-excluded",
          relative_path: "secret/hidden.md",
          locator: "L3",
          excerpt: "排除目录摘录不可泄露。",
        }),
        makeEvidence({
          document_id: "doc-visible",
          relative_path: "notes/public.md",
          locator: "L9",
          excerpt: "可见目录摘录首句。第二句忽略。",
        }),
      ],
      isEvidenceExcluded: (ev) => ev.relative_path.startsWith("secret/"),
    });
    expect(result).toBe("可见目录摘录首句。");

    const allExcluded = resolveReadOnlyPendingDraftSummary({
      enrichedEvidence: [
        makeEvidence({
          document_id: "doc-excluded",
          relative_path: "secret/hidden.md",
          locator: "L3",
          excerpt: "排除目录摘录不可泄露。",
        }),
      ],
      lookupL0,
      isEvidenceExcluded: (ev) => ev.relative_path.startsWith("secret/"),
    });
    expect(allExcluded).toBeUndefined();
    expect(lookupL0).not.toHaveBeenCalled();
  });

  it("prefers ready L0 summary over first-sentence fallback", () => {
    const result = resolveReadOnlyPendingDraftSummary({
      enrichedEvidence: [
        makeEvidence({
          locator: "L10",
          excerpt: "原文摘录首句。",
        }),
      ],
      lookupL0: () => "已就绪 L0 摘要",
    });
    expect(result).toBe("已就绪 L0 摘要");
  });

  it("truncates overly long L0 text to MAX_SUMMARY_LENGTH code points", () => {
    const longL0 = "字".repeat(MAX_SUMMARY_LENGTH + 35);
    const result = resolveReadOnlyPendingDraftSummary({
      enrichedEvidence: [makeEvidence()],
      lookupL0: () => `  ${longL0}  `,
    });
    expect(result).toBeDefined();
    expect(Array.from(result!).length).toBe(MAX_SUMMARY_LENGTH);
  });
});
