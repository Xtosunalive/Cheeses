import { describe, expect, it, vi } from "vitest";
import { createDefaultOntologyFile } from "../../../src/core/loader-truth.js";
import type { DiscoveryRunAuditor } from "../../../src/domains/ai/discovery-audit.js";
import { resolveAuthorizedScopeDocuments } from "../../../src/domains/ai/discovery-scope-resolve.js";
import { resolveDiscoveryScopeStage } from "../../../src/domains/ai/discovery-stage-scope.js";

function makeStubStore() {
  const doc = {
    document: {
      id: "doc-1",
      relative_path: "notes/a.md",
      title: "A",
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
    content_markdown: "# A",
    wikilinks: [],
  };

  return {
    getOntology: () => createDefaultOntologyFile(),
    getAccessPolicyState: () => ({
      access_policy: {
        ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
        mcp_exposure: { allowed_domain_ids: [] },
      },
      migrated_from_legacy: false,
    }),
    getDocumentById: (id: string) => (id === "doc-1" ? doc : undefined),
    listDocuments: () => [doc],
  };
}

describe("discovery-scope-resolve & discovery-stage-scope (pure, zero DB/scan)", () => {
  it("filters out unconsented docs on incremental_authorized", () => {
    const store = makeStubStore();
    const res = resolveAuthorizedScopeDocuments(
      store,
      { scope: "incremental_authorized" },
      { egress: "cloud_api" },
    );
    expect(res.documents).toEqual([]);
    expect(res.consentedDocIds).toEqual([]);
  });

  it("admits single doc with one_time_consent and records consent audit", () => {
    const store = makeStubStore();
    const appendConsentAudit = vi.fn();
    const auditor = { appendConsentAudit } as unknown as DiscoveryRunAuditor;

    const res = resolveDiscoveryScopeStage({
      store: store as unknown as Parameters<typeof resolveDiscoveryScopeStage>[0]["store"],
      auditor,
      request: { scope: "document", document_id: "doc-1", one_time_consent: true },
      slotBaseUrl: "https://api.example.com/v1",
    });

    expect(res.egress).toBe("cloud_api");
    expect(res.documents).toHaveLength(1);
    expect(appendConsentAudit).toHaveBeenCalledWith(["doc-1"], "cloud_api");
  });
});
