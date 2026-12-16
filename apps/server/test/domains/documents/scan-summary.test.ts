import type { PendingConcept, SourceDocument } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { buildUpsertForDocument } from "../../../src/domains/documents/scan-entries.js";
import {
  buildScanLibrarySummary,
  countVisiblePendingConcepts,
  formatSkippedSummaryMessage,
} from "../../../src/domains/documents/scan-summary.js";

function makeDoc(overrides: Partial<SourceDocument> = {}): SourceDocument {
  return {
    id: "doc-1",
    relative_path: "notes/a.md",
    title: "A",
    content_hash: "h1",
    acknowledged_hash: "h1",
    status: "synced",
    source_root: "default",
    mount_status: "mounted",
    ingested_at: "2026-01-01T00:00:00.000Z",
    acknowledged_at: "2026-01-01T00:00:00.000Z",
    last_scanned_at: "2026-01-01T00:00:00.000Z",
    excluded_by_blacklist: false,
    ...overrides,
  };
}

describe("scan-entries & scan-summary (pure, zero DB/scan)", () => {
  it("builds new and existing document upserts with drift detection", () => {
    const created = buildUpsertForDocument({
      safeRelPath: "notes/new.md",
      rawMarkdown: "# New",
      contentHash: "h-new",
      title: "New",
      scanNow: "2026-01-02T00:00:00.000Z",
      newId: "doc-new",
    });
    expect(created.entry.id).toBe("doc-new");
    expect(created.runtimeInfo.status).toBe("synced");

    const updated = buildUpsertForDocument({
      safeRelPath: "notes/a.md",
      rawMarkdown: "# Changed",
      contentHash: "h2",
      title: "A",
      scanNow: "2026-01-02T00:00:00.000Z",
      existingRuntime: {
        document: makeDoc(),
        content_markdown: "# Old",
        wikilinks: [],
      },
    });
    expect(updated.runtimeInfo.status).toBe("drifted");
    expect(updated.runtimeInfo.wikilinks).toEqual([]);
  });

  it("summarizes drifted, invalid concepts, skipped logs, and visible pending count", () => {
    const docs = [
      makeDoc({ id: "doc-1", status: "drifted", excluded_by_blacklist: false }),
      makeDoc({
        id: "doc-2",
        relative_path: "secret/b.md",
        status: "drifted",
        excluded_by_blacklist: true,
      }),
    ];
    const pending: PendingConcept[] = [
      {
        pending_key: "k1",
        name: "P1",
        certification: "pending",
        evidence: [
          {
            document_id: "doc-1",
            relative_path: "notes/a.md",
            content_hash: "h1",
            locator: "L1",
            excerpt: "e",
          },
        ],
      },
      {
        pending_key: "k2",
        name: "P2",
        certification: "pending",
        evidence: [
          {
            document_id: "doc-2",
            relative_path: "secret/b.md",
            content_hash: "h2",
            locator: "L1",
            excerpt: "e",
          },
        ],
      },
    ];
    const docMap = new Map(docs.map((d) => [d.id, d]));

    expect(
      countVisiblePendingConcepts(
        pending,
        [{ source_root: "default", path_prefix: "secret/", added_at: "2026-01-01T00:00:00.000Z" }],
        (id) => docMap.get(id),
      ),
    ).toBe(1);

    expect(formatSkippedSummaryMessage([])).toBeNull();
    expect(
      formatSkippedSummaryMessage([{ reason: "too_large" }, { reason: "blacklisted" }]),
    ).toContain("跳过 2 个文件");

    const summary = buildScanLibrarySummary({
      scannedDocs: 2,
      activeDocuments: docs,
      conceptRecords: [],
      pendingConcepts: pending,
      ignorePaths: [
        { source_root: "default", path_prefix: "secret/", added_at: "2026-01-01T00:00:00.000Z" },
      ],
      resolveDoc: (id) => docMap.get(id),
      autoRemovedDocs: [],
      autoRemovedConcepts: [],
      autoMovedDocs: [],
      autoCleanedRelations: [],
    });
    expect(summary.drifted_count).toBe(1);
    expect(summary.pending_count).toBe(1);
  });
});
