// @vitest-environment happy-dom
import { CertifiedConceptDetail } from "@/features/glossary/CertifiedConceptDetail";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { ToastApiBinding } from "@/lib/toast";
import type { ConceptDetailResponse, ConceptWakeupResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KAFKA_CONCEPT_ID,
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
    listConcepts: vi.fn(),
    getConceptDetail: vi.fn(),
    updateConcept: vi.fn(),
    deleteRelation: vi.fn(),
    createRelation: vi.fn(),
    getDocumentDetail: vi.fn(),
    wakeup: vi.fn(),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
  },
}));

const DETAIL: ConceptDetailResponse = buildKafkaConceptDetail();

const WAKEUP_WITH_HIT: ConceptWakeupResponse = {
  concept_id: KAFKA_CONCEPT_ID,
  name: "Apache Kafka",
  suggestions: [
    {
      document_id: "doc-9",
      source_root: "vault",
      relative_path: "notes/old-kafka.md",
      title: "Kafka 早期调研",
      locator: "L12",
      excerpt: "早期笔记中讨论过 [[Apache Kafka]] 的顺序写盘设计。",
    },
  ],
};

const WAKEUP_EMPTY: ConceptWakeupResponse = {
  concept_id: KAFKA_CONCEPT_ID,
  name: "Apache Kafka",
  suggestions: [],
};

function DetailHarness({
  onOpenDocument = () => undefined,
}: {
  onOpenDocument?: (
    documentId: string,
    lineNo?: number,
    origin?: { id: string; name: string },
  ) => void;
} = {}) {
  return (
    <AntApp>
      <ToastApiBinding />
      <CertifiedConceptDetail
        conceptId={KAFKA_CONCEPT_ID}
        libraryName="demo-vault"
        onOpenConcept={() => undefined}
        onOpenPendingConcept={() => undefined}
        onOpenDocument={onOpenDocument}
        onOpenInGraph={() => undefined}
        onBackToOrigin={() => undefined}
      />
    </AntApp>
  );
}

function renderDetail(
  client = createInteractiveQueryClient(),
  onOpenDocument?: (
    documentId: string,
    lineNo?: number,
    origin?: { id: string; name: string },
  ) => void,
): void {
  render(
    <QueryClientProvider client={client}>
      <DetailHarness onOpenDocument={onOpenDocument} />
    </QueryClientProvider>,
  );
}

async function expandWakeupPanel(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByText("历史关联推荐"));
}

describe("SPEC FTS5 reverse wakeup panel (AC-R4-05)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getConceptDetail).mockReset();
    vi.mocked(apiClient.getConceptDetail).mockResolvedValue(DETAIL);
    vi.mocked(apiClient.wakeup).mockReset();
    vi.mocked(apiClient.wakeup).mockResolvedValue(WAKEUP_WITH_HIT);
    vi.mocked(apiClient.getDocumentDetail).mockReset();
    vi.mocked(apiClient.getDocumentDetail).mockResolvedValue({
      document: {
        id: "doc-9",
        relative_path: "notes/old-kafka.md",
        title: "Kafka 早期调研",
        acknowledged_hash: "sha256:111",
        content_hash: "sha256:doc9current",
        status: "synced",
        source_root: "default",
        mount_status: "mounted",
        excluded_by_blacklist: false,
        ingested_at: "2026-12-01T00:00:00Z",
        acknowledged_at: "2026-12-01T00:00:00Z",
      },
      content_markdown: "",
      wikilinks: [],
      mentioned_concepts: [],
      resolved_domains: [],
      ai_policy_decision: { decision: "allow", reasons: [] },
    });
    vi.mocked(apiClient.updateConcept).mockReset();
    vi.mocked(apiClient.updateConcept).mockResolvedValue({
      concept: DETAIL.concept,
      file_sha256: "sha256:next",
      ontology_version: 3,
    });
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("stays dormant while collapsed and fetches suggestions on first expand", async () => {
    const client = createInteractiveQueryClient();
    renderDetail(client);
    await screen.findByTestId("certified-concept-detail");
    expect(screen.getByTestId("wakeup-panel")).not.toBeNull();
    expect(apiClient.wakeup).not.toHaveBeenCalled();

    const user = userEvent.setup();
    await expandWakeupPanel(user);

    await waitFor(() => expect(apiClient.wakeup).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.wakeup).mock.calls[0]?.[0]).toBe(KAFKA_CONCEPT_ID);

    // suggestion row: title + relative_path + locator badge + excerpt
    const row = await screen.findByTestId("wakeup-suggestion");
    expect(row.getAttribute("data-document-id")).toBe("doc-9");
    expect(screen.getByText("Kafka 早期调研")).not.toBeNull();
    expect(screen.getByText("notes/old-kafka.md")).not.toBeNull();
    expect(screen.getByText("L12")).not.toBeNull();
    expect(screen.getByText("早期笔记中讨论过 [[Apache Kafka]] 的顺序写盘设计。")).not.toBeNull();
    expect(screen.getByTestId("btn-adopt-evidence-doc-9-L12")).not.toBeNull();
  });

  it("clicking a suggestion evidence line jumps to the document at the locator line (与来源证据同一交互)", async () => {
    const onOpenDocument = vi.fn();
    renderDetail(createInteractiveQueryClient(), onOpenDocument);
    const user = userEvent.setup();
    await screen.findByTestId("certified-concept-detail");
    await expandWakeupPanel(user);

    const line = await screen.findByTestId("wakeup-suggestion-line");
    await user.click(line);

    expect(onOpenDocument).toHaveBeenCalledTimes(1);
    expect(onOpenDocument).toHaveBeenCalledWith(
      "doc-9",
      12,
      expect.objectContaining({ id: KAFKA_CONCEPT_ID }),
    );
  });

  it("adopting a suggestion PATCHes append_evidence with the document content_hash and required fields", async () => {
    renderDetail();
    const user = userEvent.setup();
    await screen.findByTestId("certified-concept-detail");
    await expandWakeupPanel(user);
    const adoptButton = await screen.findByTestId("btn-adopt-evidence-doc-9-L12");
    await user.click(adoptButton);

    await waitFor(() => expect(apiClient.getDocumentDetail).toHaveBeenCalledWith("doc-9"));
    await waitFor(() => expect(apiClient.updateConcept).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.updateConcept).mock.calls[0]?.[0]).toBe(KAFKA_CONCEPT_ID);
    const payload = vi.mocked(apiClient.updateConcept).mock.calls[0]?.[1] as Record<
      string,
      unknown
    >;
    expect(payload.append_evidence).toEqual({
      document_id: "doc-9",
      relative_path: "notes/old-kafka.md",
      content_hash: "sha256:doc9current",
      locator: "L12",
      excerpt: "早期笔记中讨论过 [[Apache Kafka]] 的顺序写盘设计。",
    });
    // mandatory PATCH fields + optimistic concurrency carry-over
    expect(payload.name).toBe("Apache Kafka");
    expect(payload.summary).toBe("高吞吐分布式消息系统。");
    expect(payload.key_points).toEqual(["顺序写盘与零拷贝"]);
    expect(payload.expected_file_sha256).toBe("sha256:deadbeef");

    // success toast
    await waitFor(() =>
      expect(screen.getByTestId("app-toast").textContent).toContain("已收录此出处"),
    );
  });

  it("refreshes suggestions after adoption so the linked document disappears", async () => {
    vi.mocked(apiClient.wakeup)
      .mockResolvedValueOnce(WAKEUP_WITH_HIT)
      .mockResolvedValueOnce(WAKEUP_EMPTY);

    const client = createInteractiveQueryClient();
    renderDetail(client);
    const user = userEvent.setup();
    await screen.findByTestId("certified-concept-detail");
    await expandWakeupPanel(user);
    await user.click(await screen.findByTestId("btn-adopt-evidence-doc-9-L12"));

    // invalidation refetches the wakeup query; the adopted doc no longer appears
    await waitFor(() => expect(apiClient.wakeup).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId("wakeup-empty")).not.toBeNull();
    expect(screen.getByText("暂未发现可唤醒的历史文档")).not.toBeNull();
    expect(screen.queryByTestId("wakeup-suggestion")).toBeNull();
  });

  it("shows the empty-state message when there are no suggestions", async () => {
    vi.mocked(apiClient.wakeup).mockResolvedValue(WAKEUP_EMPTY);
    renderDetail();
    const user = userEvent.setup();
    await screen.findByTestId("certified-concept-detail");
    await expandWakeupPanel(user);

    expect(await screen.findByTestId("wakeup-empty")).not.toBeNull();
    expect(screen.getByText("暂未发现可唤醒的历史文档")).not.toBeNull();
    // the original evidence of the concept remains untouched in the same frame
    expect(screen.getByTestId("concept-evidence-section")).not.toBeNull();
  });
});
