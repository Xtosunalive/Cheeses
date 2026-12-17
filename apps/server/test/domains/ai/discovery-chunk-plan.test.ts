import { describe, expect, it } from "vitest";
import { planDocumentChunks } from "../../../src/domains/ai/discovery-chunk-plan.js";
import {
  buildDiscoveryResponse,
  emptyRunTotals,
} from "../../../src/domains/ai/discovery-run-types.js";
import type { PiiGuard } from "../../../src/domains/ai/pii-guard.js";

describe("discovery-chunk-plan & discovery-run-types (pure, zero DB/scan)", () => {
  it("plans fenced chunks and drops only grounding block when grounding hits skip", () => {
    const stubGuard: PiiGuard = {
      guard: (text: string) => {
        if (text.includes("SECRET_GROUNDING")) {
          return { action: "skip", hit_summary: "secret" };
        }
        return { action: "pass", text, restore_map: [] };
      },
    } as unknown as PiiGuard;

    const planned = planDocumentChunks(
      {
        document: {
          id: "d1",
          relative_path: "notes/a.md",
          content_hash: "h1",
          title: "Doc A",
        },
        content_markdown: "# Heading\n\nClean body line.",
      },
      "https://api.example.com/v1",
      stubGuard,
      { resolveForChunk: () => "SECRET_GROUNDING" },
    );

    expect(planned.skipped).toBe(false);
    if (!planned.skipped && planned.plan) {
      expect(planned.plan.units).toHaveLength(1);
      expect(planned.plan.units[0]!.groundingReferenceBlock).toBe("");
      expect(planned.plan.units[0]!.chunk.verify_text).toContain("Clean body line.");
    }
  });

  it("builds discovery response with incomplete_batches sum", () => {
    const totals = emptyRunTotals();
    totals.repairedBatches = 1;
    totals.truncatedBatches = 2;
    const res = buildDiscoveryResponse("run-1", "completed", totals);
    expect(res.incomplete_batches).toBe(3);
  });
});
