import { describe, expect, it } from "vitest";
import {
  resolveDiscoveryFinalStatus,
  summarizeDocDiscoveryStatusReason,
} from "../../../src/domains/ai/discovery-stage-cluster.js";
import {
  buildDiscoveryIdempotencyKey,
  filterDiscoveryCandidates,
} from "../../../src/domains/ai/discovery-stage-watermarks.js";

describe("discovery stages pure helpers (zero DB/scan)", () => {
  it("resolves final status across skipped_pii, failed, and completed", () => {
    expect(resolveDiscoveryFinalStatus({ processed: 0, piiSkipped: 2, failedBatches: 0 }, 0)).toBe(
      "skipped_pii",
    );
    expect(resolveDiscoveryFinalStatus({ processed: 1, piiSkipped: 0, failedBatches: 1 }, 0)).toBe(
      "failed",
    );
    expect(resolveDiscoveryFinalStatus({ processed: 2, piiSkipped: 0, failedBatches: 1 }, 1)).toBe(
      "completed",
    );
  });

  it("summarizes truncated vs malformed failure reason", () => {
    expect(summarizeDocDiscoveryStatusReason({ truncatedBatches: 1 })).toContain("截断");
    expect(summarizeDocDiscoveryStatusReason({ truncatedBatches: 0 })).toContain("格式异常");
  });

  it("filters candidates by watermark and builds deterministic idempotency key", () => {
    const docs = [
      {
        document: {
          id: "b",
          relative_path: "b.md",
          title: "B",
          content_hash: "hb",
          acknowledged_hash: "hb",
          status: "synced" as const,
          source_root: "default",
          mount_status: "mounted" as const,
          ingested_at: "2026-01-01T00:00:00.000Z",
          acknowledged_at: "2026-01-01T00:00:00.000Z",
          last_scanned_at: "2026-01-01T00:00:00.000Z",
          excluded_by_blacklist: false,
        },
        content_markdown: "# B",
        wikilinks: [],
      },
      {
        document: {
          id: "a",
          relative_path: "a.md",
          title: "A",
          content_hash: "ha",
          acknowledged_hash: "ha",
          status: "synced" as const,
          source_root: "default",
          mount_status: "mounted" as const,
          ingested_at: "2026-01-01T00:00:00.000Z",
          acknowledged_at: "2026-01-01T00:00:00.000Z",
          last_scanned_at: "2026-01-01T00:00:00.000Z",
          excluded_by_blacklist: false,
        },
        content_markdown: "# A",
        wikilinks: [],
      },
    ];

    const filtered = filterDiscoveryCandidates({
      documents: docs,
      force: false,
      processedHashes: { a: "ha" },
      piiPolicyHash: "",
      modelFingerprint: "m1",
    });
    expect(filtered.map((d) => d.document.id)).toEqual(["b"]);
    expect(buildDiscoveryIdempotencyKey("incremental_authorized", docs)).toBe(
      "incremental_authorized:a@ha,b@hb",
    );
  });
});
