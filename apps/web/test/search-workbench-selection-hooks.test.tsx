// @vitest-environment happy-dom

import type { SearchScopeTab } from "@/features/search/search-workbench-helpers";
import {
  useSearchMetadataLookups,
  useSearchWorkbenchSelection,
} from "@/features/search/useSearchWorkbenchSelection";
import { apiClient } from "@/lib/api-client";
import {
  type ConceptDetailResponse,
  DEFAULT_DOMAIN_ID,
  type PassageRecord,
  type SearchConceptHit,
} from "@cheeses/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const stubConcepts: SearchConceptHit[] = [
  {
    id: "c-cert-1",
    name: "JWT",
    certification: "certified",
    summary: "Token",
    snippet: "Token",
    match_field: "name",
    note_path: "concepts/c-cert-1.md",
    aliases: [],
  },
  {
    id: "c-pend-1",
    pending_key: "pk-1",
    name: "OAuth",
    certification: "pending",
    summary: "Pending",
    snippet: "Pending",
    match_field: "name",
    note_path: "",
    aliases: [],
  },
];

const stubPassages: PassageRecord[] = [
  {
    passage_id: "pas-1",
    document_id: "doc-1",
    source_root: "default",
    relative_path: "notes/a.md",
    dir_path: "notes",
    document_title: "A",
    heading_path: ["H1"],
    passage_kind: "prose",
    block_id: null,
    start_line: 1,
    end_line: 3,
    char_count: 11,
    passage_hash: "ph-1",
    anchors: { tags: [], codes: [], versions: [], wikilinks: [], project_scope: null },
    event_date: null,
    ordinal: 0,
    content: "JWT passage",
  },
];

const stubDetail: ConceptDetailResponse = {
  concept: {
    id: "c-cert-1",
    domain_ids: [DEFAULT_DOMAIN_ID],
    name: "JWT",
    aliases: [],
    summary: "Token",
    key_points: ["K1", "K2"],
    properties: {},
    tags: [],
    evidence: [],
    lifecycle: "active",
    certification: "certified",
    format_status: "valid",
    note_path: "concepts/c-cert-1.md",
    ontology_version: 1,
  },
  file_sha256: "sha-jwt",
  free_body_markdown: "",
  all_sources_removed: false,
  evidence: [],
  relations: [],
  pending_relations: [],
};

function SearchHooksHarness() {
  const [scope, setScope] = useState<SearchScopeTab>("all");
  const selection = useSearchWorkbenchSelection(scope, stubConcepts, stubPassages, setScope);
  const selectedCertifiedId =
    selection.activeConceptHit?.certification === "certified"
      ? selection.activeConceptHit.id
      : null;
  const lookups = useSearchMetadataLookups(selectedCertifiedId);

  return (
    <div>
      <span data-testid="scope">{scope}</span>
      <span data-testid="active-concept">{selection.activeConceptHit?.id ?? "none"}</span>
      <span data-testid="active-passage">{selection.activePassage?.passage_id ?? "none"}</span>
      <span data-testid="expanded-cert">
        {String(Boolean(selection.expandedConceptIds["c-cert-1"]))}
      </span>
      <span data-testid="detail-name">{lookups.conceptDetail?.concept.name ?? "none"}</span>
      <span data-testid="domain-name">
        {lookups.domainNameById.get(DEFAULT_DOMAIN_ID) ?? "none"}
      </span>
      <span data-testid="type-label">{lookups.conceptTypeLabelByKey.get("term") ?? "none"}</span>
      <button type="button" onClick={() => selection.selectConcept("c-cert-1")}>
        select-cert
      </button>
      <button type="button" onClick={() => selection.selectConcept("pk-1")}>
        select-pending
      </button>
      <button type="button" onClick={() => selection.selectPassage("pas-1")}>
        select-passage
      </button>
      <button type="button" onClick={() => selection.toggleConceptExpand("c-cert-1")}>
        toggle-expand
      </button>
      <button type="button" onClick={() => selection.handleScopeChange("concepts")}>
        scope-concepts
      </button>
      <button type="button" onClick={() => selection.handleScopeChange("passages")}>
        scope-passages
      </button>
      <button type="button" onClick={() => selection.handleScopeChange("documents")}>
        scope-documents
      </button>
      <button type="button" onClick={() => selection.handleScopeChange("all")}>
        scope-all
      </button>
    </div>
  );
}

function mountSearchHooks() {
  const detailSpy = vi.spyOn(apiClient, "getConceptDetail").mockResolvedValue(stubDetail);
  vi.spyOn(apiClient, "listDomains").mockResolvedValue({
    domains: [
      {
        id: DEFAULT_DOMAIN_ID,
        name: "默认域",
        color: "sky",
        match_tags: [],
        linked_doc_ids: [],
        linked_dir_prefixes: [],
        description: "",
      },
    ],
    ontology_version: 1,
  });
  vi.spyOn(apiClient, "listConceptTypes").mockResolvedValue({
    items: [{ key: "term", label: "术语", suggested_property_keys: [], description: "" }],
    ontology_version: 1,
  });

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <SearchHooksHarness />
    </QueryClientProvider>,
  );
  return { detailSpy };
}

describe("useSearchMetadataLookups & useSearchWorkbenchSelection (mounted hooks)", () => {
  it("handles concept detail query gating, expand/collapse, mutual exclusion, toggle-off, and scope cleanup", async () => {
    const detailSpy = vi.spyOn(apiClient, "getConceptDetail").mockResolvedValue(stubDetail);
    vi.spyOn(apiClient, "listDomains").mockResolvedValue({
      domains: [
        {
          id: DEFAULT_DOMAIN_ID,
          name: "默认域",
          color: "sky",
          match_tags: [],
          linked_doc_ids: [],
          linked_dir_prefixes: [],
          description: "",
        },
      ],
      ontology_version: 1,
    });
    vi.spyOn(apiClient, "listConceptTypes").mockResolvedValue({
      items: [{ key: "term", label: "术语", suggested_property_keys: [], description: "" }],
      ontology_version: 1,
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <SearchHooksHarness />
      </QueryClientProvider>,
    );

    // 1. 初始未选中已认证概念时，详情查询不触发；元数据查询正常加载
    await waitFor(() => {
      expect(screen.getByTestId("domain-name").textContent).toBe("默认域");
      expect(screen.getByTestId("type-label").textContent).toBe("术语");
    });
    expect(detailSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId("detail-name").textContent).toBe("none");

    // 2. 选中已认证概念 -> 触发详情查询并渲染结果
    act(() => {
      screen.getByText("select-cert").click();
    });
    await waitFor(() => {
      expect(screen.getByTestId("active-concept").textContent).toBe("c-cert-1");
      expect(screen.getByTestId("detail-name").textContent).toBe("JWT");
    });
    expect(detailSpy).toHaveBeenCalledTimes(1);
    expect(detailSpy).toHaveBeenCalledWith("c-cert-1");

    // 3. 展开与收起概念节点
    expect(screen.getByTestId("expanded-cert").textContent).toBe("false");
    act(() => {
      screen.getByText("toggle-expand").click();
    });
    expect(screen.getByTestId("expanded-cert").textContent).toBe("true");
    act(() => {
      screen.getByText("toggle-expand").click();
    });
    expect(screen.getByTestId("expanded-cert").textContent).toBe("false");

    // 4. 原段与概念互斥；选中原段后清空概念且停用详情查询
    act(() => {
      screen.getByText("select-passage").click();
    });
    expect(screen.getByTestId("active-passage").textContent).toBe("pas-1");
    expect(screen.getByTestId("active-concept").textContent).toBe("none");
    expect(screen.getByTestId("detail-name").textContent).toBe("none");
    expect(detailSpy).toHaveBeenCalledTimes(1);

    // 5. 切到 concepts 范围应清理原段选择（再切回 all 仍保持已清理）
    act(() => {
      screen.getByText("scope-concepts").click();
    });
    expect(screen.getByTestId("scope").textContent).toBe("concepts");
    act(() => {
      screen.getByText("scope-all").click();
    });
    expect(screen.getByTestId("active-passage").textContent).toBe("none");

    // 6. 选中待认证概念 -> 重复点同一概念取消选择；详情查询不因 pending 触发
    act(() => {
      screen.getByText("select-pending").click();
    });
    expect(screen.getByTestId("active-concept").textContent).toBe("c-pend-1");
    expect(detailSpy).toHaveBeenCalledTimes(1);
    act(() => {
      screen.getByText("select-pending").click();
    });
    expect(screen.getByTestId("active-concept").textContent).toBe("none");

    // 7. 切到 passages 范围应清理概念选择；切到 documents 应同时清理两者
    act(() => {
      screen.getByText("select-cert").click();
    });
    expect(screen.getByTestId("active-concept").textContent).toBe("c-cert-1");
    act(() => {
      screen.getByText("scope-passages").click();
    });
    act(() => {
      screen.getByText("scope-all").click();
    });
    expect(screen.getByTestId("active-concept").textContent).toBe("none");

    act(() => {
      screen.getByText("select-passage").click();
    });
    expect(screen.getByTestId("active-passage").textContent).toBe("pas-1");
    act(() => {
      screen.getByText("scope-documents").click();
    });
    act(() => {
      screen.getByText("scope-all").click();
    });
    expect(screen.getByTestId("active-passage").textContent).toBe("none");
    expect(screen.getByTestId("active-concept").textContent).toBe("none");
  });

  it("clears selected passage when selecting a concept in all scope (reverse mutual exclusion)", async () => {
    mountSearchHooks();

    act(() => {
      screen.getByText("select-passage").click();
    });
    expect(screen.getByTestId("active-passage").textContent).toBe("pas-1");

    act(() => {
      screen.getByText("select-cert").click();
    });
    await waitFor(() => {
      expect(screen.getByTestId("active-concept").textContent).toBe("c-cert-1");
      expect(screen.getByTestId("detail-name").textContent).toBe("JWT");
    });
    expect(screen.getByTestId("active-passage").textContent).toBe("none");
  });

  it("toggles off passage selection when clicking the same passage twice", () => {
    mountSearchHooks();

    act(() => {
      screen.getByText("select-passage").click();
    });
    expect(screen.getByTestId("active-passage").textContent).toBe("pas-1");

    act(() => {
      screen.getByText("select-passage").click();
    });
    expect(screen.getByTestId("active-passage").textContent).toBe("none");
  });

  it("clears selected concept and detail when switching to documents scope and returning to all", async () => {
    mountSearchHooks();

    act(() => {
      screen.getByText("select-cert").click();
    });
    await waitFor(() => {
      expect(screen.getByTestId("active-concept").textContent).toBe("c-cert-1");
      expect(screen.getByTestId("detail-name").textContent).toBe("JWT");
    });

    act(() => {
      screen.getByText("scope-documents").click();
    });
    expect(screen.getByTestId("scope").textContent).toBe("documents");
    expect(screen.getByTestId("active-concept").textContent).toBe("none");
    expect(screen.getByTestId("detail-name").textContent).toBe("none");

    act(() => {
      screen.getByText("scope-all").click();
    });
    expect(screen.getByTestId("scope").textContent).toBe("all");
    expect(screen.getByTestId("active-concept").textContent).toBe("none");
    expect(screen.getByTestId("detail-name").textContent).toBe("none");
  });
});
