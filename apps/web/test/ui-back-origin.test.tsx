// @vitest-environment happy-dom
import { App } from "@/App";
import { apiClient } from "@/lib/api-client";
import { parseHashRoute, serializeRoute } from "@/lib/router";
import type {
  ConceptDetailResponse,
  ConceptStatusFilter,
  DocumentDetailResponse,
  DocumentsTreeResponse,
  ListConceptsResponse,
  SystemStatusResponse,
} from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildDocumentDetail,
  buildKafkaConceptDetail,
  createInteractiveQueryClient,
  flushModalMotion,
  setupDomShims,
} from "./helpers/ui-test-utils";

vi.mock("@/lib/api-client", () => ({
  ApiClientError: class ApiClientError extends Error {
    constructor(
      public status: number,
      public code: string,
      message: string,
    ) {
      super(message);
    }
  },
  apiClient: {
    getSystemStatus: vi.fn(),
    scanLibrary: vi.fn(),
    rebuildIndex: vi.fn(),
    listConcepts: vi.fn(),
    getConceptDetail: vi.fn(),
    getPendingConceptDetail: vi.fn(),
    listDomains: vi.fn(),
    updateConcept: vi.fn(),
    deleteRelation: vi.fn(),
    createRelation: vi.fn(),
    wakeup: vi.fn(),
    search: vi.fn(),
    getDocumentsTree: vi.fn(),
    getSettings: vi.fn(),
    addIgnorePath: vi.fn(),
    removeIgnorePath: vi.fn(),
    updateWatcherEnabled: vi.fn(),
    getDocumentDetail: vi.fn(),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
    listPendingRelations: vi.fn(async () => ({ items: [], total: 0 })),
  },
}));

const STATUS: SystemStatusResponse = {
  library_name: "demo-vault",
  ontology_version: 1,
  last_synced_at: "2026-12-03T09:00:00Z",
  watcher_enabled: true,
  git_available: false,
  counts: {
    docs: 2,
    drifted_docs: 0,
    concepts: 1,
    pending_concepts: 0,
    invalid_concepts: 0,
    relations: 0,
  },
  recent_sync_events: [],
  load_error: null,
};

const KAFKA_CARD: ListConceptsResponse["items"][number] = {
  id: "c-kafka",
  name: "Apache Kafka",
  aliases: ["Kafka"],
  summary: "高吞吐分布式消息系统。",
  key_points_preview: ["顺序写盘"],
  tags: [],
  certification: "certified",
  format_status: "valid",
  properties_count: 1,
  relations_count: 0,
  evidence_count: 1,
  has_drifted_source: false,
  note_path: "concepts/Apache-Kafka.md",
};

const CERTIFIED_LIST: ListConceptsResponse = {
  items: [KAFKA_CARD],
  groups: [
    {
      key: "默认知识域",
      label: "默认知识域",
      count: 1,
      items: [KAFKA_CARD],
    },
  ],
  counts: { all: 1, pending: 0, certified: 1, invalid: 0 },
  tags: [],
};

const DETAIL: ConceptDetailResponse = buildKafkaConceptDetail();

const DOC_TREE: DocumentsTreeResponse = {
  tree: [],
  items: [],
  total: 0,
  drifted_count: 0,
};

const DOC_DETAIL: DocumentDetailResponse = buildDocumentDetail({
  documentId: "doc-1",
  relativePath: "notes/kafka.md",
  contentMarkdown: "# Kafka 实践笔记\n正文。",
});

function renderApp(): ReactNode {
  return (
    <QueryClientProvider client={createInteractiveQueryClient()}>
      <App />
    </QueryClientProvider>
  );
}

describe("SPEC back-to-origin navigation with hash filter memory (AC-R5-04)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getSystemStatus).mockReset();
    vi.mocked(apiClient.getSystemStatus).mockResolvedValue(STATUS);
    vi.mocked(apiClient.listConcepts).mockReset();
    vi.mocked(apiClient.listConcepts).mockImplementation(async (query) => {
      const status: ConceptStatusFilter = query?.status ?? "all";
      if (status === "all" || status === "certified") {
        return CERTIFIED_LIST;
      }
      return {
        ...CERTIFIED_LIST,
        items: [],
        groups: [],
        counts: { all: 0, pending: 0, certified: 0, invalid: 0 },
      };
    });
    vi.mocked(apiClient.getConceptDetail).mockReset();
    vi.mocked(apiClient.getConceptDetail).mockResolvedValue(DETAIL);
    vi.mocked(apiClient.getDocumentsTree).mockReset();
    vi.mocked(apiClient.getDocumentsTree).mockResolvedValue(DOC_TREE);
    vi.mocked(apiClient.getDocumentDetail).mockReset();
    vi.mocked(apiClient.getDocumentDetail).mockResolvedValue(DOC_DETAIL);
    window.location.hash = "#/glossary";
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
    window.location.hash = "#/glossary";
  });

  it("round-trips the concepts hash query filters through parse/serialize", () => {
    const route = parseHashRoute("#/glossary?status=certified&tag=%E6%9E%B6%E6%9E%84&q=kafka");
    expect(route).toEqual({
      view: "glossary",
      status: "certified",
      tag: "架构",
      q: "kafka",
    });
    expect(serializeRoute(route)).toBe(
      "#/glossary?status=certified&tag=%E6%9E%B6%E6%9E%84&q=kafka",
    );
    // invalid status falls back to default without carrying garbage in the hash
    expect(parseHashRoute("#/glossary?status=retired")).toEqual({
      view: "glossary",
      status: undefined,
      tag: undefined,
      q: undefined,
    });
    expect(serializeRoute({ view: "glossary", status: "all", tag: undefined, q: undefined })).toBe(
      "#/glossary",
    );
  });

  it("list with certified hash tab opens detail and 返回上一页 restores the original filtered hash", async () => {
    const user = userEvent.setup();
    window.location.hash = "#/glossary?status=certified";
    render(renderApp());

    const card = await screen.findByTestId("concept-card");
    await waitFor(() =>
      expect(apiClient.listConcepts).toHaveBeenCalledWith(
        expect.objectContaining({ status: "certified" }),
      ),
    );

    await user.click(card);
    await waitFor(() => expect(window.location.hash).toBe("#/glossary/c-kafka"));
    await screen.findByTestId("certified-concept-detail");

    await user.click(screen.getByTestId("btn-back-to-origin"));
    await waitFor(() => expect(window.location.hash).toBe("#/glossary?status=certified"));

    // the list is restored with the certified filter still applied
    const restoredCard = await screen.findByTestId("concept-card");
    expect(restoredCard.getAttribute("data-certification")).toBe("certified");
    expect(vi.mocked(apiClient.listConcepts).mock.calls.at(-1)?.[0]?.status).toBe("certified");
  });

  it("document detail opens a concept page and 返回上一页 goes back to the document", async () => {
    const user = userEvent.setup();
    window.location.hash = "#/sources/doc-1";
    render(renderApp());
    await waitFor(() => expect(apiClient.getDocumentDetail).toHaveBeenCalledWith("doc-1"));

    // entering the concept detail from the document keeps the document as origin
    window.location.hash = "#/glossary/c-kafka";
    await screen.findByTestId("certified-concept-detail");
    await user.click(screen.getByTestId("btn-back-to-origin"));
    await waitFor(() => expect(window.location.hash).toBe("#/sources/doc-1"));
  });

  it("falls back to the default landing route when the detail page was opened directly from a URL", async () => {
    const user = userEvent.setup();
    window.location.hash = "#/glossary/c-kafka";
    render(renderApp());
    await screen.findByTestId("certified-concept-detail");
    await user.click(screen.getByTestId("btn-back-to-origin"));
    await waitFor(() => expect(window.location.hash).toBe("#/search"));
  });
});
