import { DEFAULT_DOMAIN_ID } from "@cheeses/shared";
import { describe, expect, it, vi } from "vitest";
import { createDefaultOntologyFile } from "../../../src/core/loader-truth.js";
import type { DiscoveryRunAuditor } from "../../../src/domains/ai/discovery-audit.js";
import { emptyRunTotals } from "../../../src/domains/ai/discovery-run-types.js";
import { executeDiscoveryPlansStage } from "../../../src/domains/ai/discovery-stage-execute.js";
import { buildDiscoveryChunkPlansStage } from "../../../src/domains/ai/discovery-stage-plan.js";
import type { PiiGuard } from "../../../src/domains/ai/pii-guard.js";

function makeRuntimeDoc() {
  return {
    document: {
      id: "doc-1",
      relative_path: "notes/a.md",
      title: "Doc A",
      content_hash: "h1",
      acknowledged_hash: "h1",
      status: "synced" as const,
      source_root: "default",
      mount_status: "mounted" as const,
      ingested_at: "2026-01-01T00:00:00.000Z",
      acknowledged_at: "2026-01-01T00:00:00.000Z",
      last_scanned_at: "2026-01-01T00:00:00.000Z",
      excluded_by_blacklist: false,
    },
    content_markdown: "# Heading\n\nBody text.",
    wikilinks: [],
  };
}

describe("discovery-stage-plan & discovery-stage-execute (pure, zero DB/scan)", () => {
  it("records skippedPlanHashes and pii audit when piiGuard skips document", async () => {
    const appendPiiAudit = vi.fn();
    const totals = emptyRunTotals();
    const res = await buildDiscoveryChunkPlansStage({
      store: {
        conceptsById: new Map(),
        documentsById: new Map(),
        getOntology: () => ({
          spec_version: "1.0",
          ontology_version: 1,
          domains: [
            {
              id: DEFAULT_DOMAIN_ID,
              name: "默认域",
              color: "sky" as const,
              description: "",
              linked_doc_ids: [],
              linked_dir_prefixes: [],
              match_tags: [],
            },
          ],
          relation_types: [],
          concept_types: [],
          ignore_paths: [],
        }),
        getAccessPolicyState: () => ({
          access_policy: {
            ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
            mcp_exposure: { allowed_domain_ids: [] },
          },
          migrated_from_legacy: false,
        }),
      } as unknown as Parameters<typeof buildDiscoveryChunkPlansStage>[0]["store"],
      security: undefined,
      piiGuard: {
        guard: () => ({ action: "skip", hit_summary: "phone" }),
      } as unknown as PiiGuard,
      auditor: { appendPiiAudit } as unknown as DiscoveryRunAuditor,
      candidates: [makeRuntimeDoc()],
      certified: [],
      slotBaseUrl: "https://api.example.com/v1",
      egress: "cloud_api",
      piiPolicyHash: "pol-1",
      totals,
    });

    expect(res.plans).toEqual([]);
    expect(res.skippedPlanHashes["doc-1"]).toContain("pol-1");
    expect(totals.piiSkipped).toBe(1);
    expect(appendPiiAudit).toHaveBeenCalledWith(
      "skipped",
      "doc-1",
      expect.stringContaining("phone"),
    );
  });

  it("handles empty plans cleanly in executeDiscoveryPlansStage without LLM calls", async () => {
    const callLlm = vi.fn();
    const res = await executeDiscoveryPlansStage({
      store: {} as Parameters<typeof executeDiscoveryPlansStage>[0]["store"],
      piiGuard: {} as PiiGuard,
      auditor: {} as DiscoveryRunAuditor,
      callLlm,
      runId: "run-1",
      request: { scope: "incremental_authorized" },
      documents: [],
      plans: [],
      processedHashes: {},
      totals: emptyRunTotals(),
      slot: {
        enabled: true,
        base_url: "http://127.0.0.1:11434/v1",
        model: "m",
        timeout_ms: 1000,
      } as unknown as Parameters<typeof executeDiscoveryPlansStage>[0]["slot"],
      apiKey: "",
      ontology: createDefaultOntologyFile(),
      decisions: [],
      certified: [],
      relationTypeLines: [],
      modelFingerprint: "fp-1",
    });

    expect(callLlm).not.toHaveBeenCalled();
    expect(res.succeededPlansCount).toBe(0);
    expect(res.succeededPlanHashes).toEqual({});
  });
});
