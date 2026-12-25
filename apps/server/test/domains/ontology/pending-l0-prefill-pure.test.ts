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

  it("returns undefined when no visible evidence or no ready L0 exists", () => {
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
        enrichedEvidence: [makeEvidence()],
        lookupL0: lookupNull,
      }),
    ).toBeUndefined();
    expect(lookupNull).toHaveBeenCalledTimes(1);

    expect(
      resolveReadOnlyPendingDraftSummary({
        enrichedEvidence: [makeEvidence()],
        lookupL0: () => "   ",
      }),
    ).toBeUndefined();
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
