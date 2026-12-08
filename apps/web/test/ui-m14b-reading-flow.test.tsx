// @vitest-environment happy-dom
import { CentralPendingRelationsPanel } from "@/features/glossary/PendingRelationsSection";
import { SelectionToolbar } from "@/features/sources/SelectionToolbar";
import { WikilinkMarkdownPreview } from "@/features/sources/WikilinkMarkdownPreview";
import { HOVER_CLOSE_DELAY_MS, HOVER_OPEN_DELAY_MS } from "@/features/sources/useConceptHoverCard";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type { ConceptDetailResponse, PendingConceptDetailResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  KAFKA_CONCEPT_ID,
  buildKafkaConceptDetail,
  createInteractiveQueryClient,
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
    getConceptDetail: vi.fn(),
    getPendingConceptDetail: vi.fn(),
    confirmConcept: vi.fn(),
    rejectConcept: vi.fn(),
    listDomains: vi.fn(),
    updateConcept: vi.fn(),
    listPendingRelations: vi.fn(),
    confirmPendingRelation: vi.fn(),
    rejectPendingRelation: vi.fn(),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
  },
}));

const READY_PENDING: PendingConceptDetailResponse = {
  pending_key: "背压机制",
  name: "背压机制",
  certification: "pending",
  draft_summary: "通知上游降速以保护下游稳定性的流控机制。",
  draft_key_points: ["防止消费端内存溢出"],
  draft_properties: {},
  ready_to_confirm: true,
  evidence: [
    {
      document_id: "doc-1",
      relative_path: "notes/stream.md",
      content_hash: "sha256:stream",
      locator: "L1",
      excerpt: "流式计算常结合 [[Apache Kafka]] 与 [[背压机制]]。",
      source_exists: true,
      source_status: "synced",
    },
  ],
};

function buildCertifiedDetail(): ConceptDetailResponse {
  const base = buildKafkaConceptDetail();
  return {
    ...base,
    evidence: [
      {
        document_id: "doc-1",
        relative_path: "notes/stream.md",
        content_hash: "sha256:stream",
        locator: "L1",
        excerpt: "流式计算常结合 [[Apache Kafka]] 与 [[背压机制]]。",
        source_exists: true,
        source_status: "synced",
      },
    ],
  };
}

describe("v1.4 M14b UI: 概念浮卡（悬停防抖 + 点击固定）、1 击暂存工具条与集中待确认关系", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("opens hover card after 120ms debounce, keeps it open when moving into card, and pins immediately on click", async () => {
    vi.useFakeTimers();
    vi.mocked(apiClient.getConceptDetail).mockResolvedValue(buildCertifiedDetail());
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(READY_PENDING);
    vi.mocked(apiClient.confirmConcept).mockResolvedValue({
      concept: buildCertifiedDetail().concept,
      file_sha256: "sha256:new",
      ontology_version: 2,
    });

    const qc = createInteractiveQueryClient();
    const targetMap = new Map([
      [
        "apache kafka",
        {
          entityKey: `certified::${KAFKA_CONCEPT_ID}`,
          kind: "certified" as const,
          name: "Apache Kafka",
          colorIndex: 0,
        },
      ],
      [
        "背压机制",
        {
          entityKey: "pending::背压机制",
          kind: "pending" as const,
          name: "背压机制",
          colorIndex: 1,
        },
      ],
    ]);

    render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <WikilinkMarkdownPreview
            documentId="doc-1"
            content="流式计算常结合 [[Apache Kafka]] 与 [[背压机制]]。"
            targetConceptMap={targetMap}
            onSelectConcept={vi.fn()}
            onOpenCertifiedDrawer={vi.fn()}
            onOpenPendingDrawer={vi.fn()}
            onOpenInGraph={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    const pills = screen.getAllByTestId("wikilink-highlight");
    const kafkaPill = pills[0]!;
    const pendingPill = pills[1]!;

    // 1. 悬停 120ms 防抖：80ms 时不应弹出，满 120ms 后弹出
    fireEvent.mouseMove(kafkaPill);
    act(() => {
      vi.advanceTimersByTime(HOVER_OPEN_DELAY_MS - 40);
    });
    expect(screen.queryByTestId("concept-hover-card")).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    const card = screen.getByTestId("concept-hover-card");
    expect(card.dataset.conceptKind).toBe("certified");
    expect(card.dataset.pinned).toBe("false");

    // 2. 移出标注词启动 180ms 定时，但移入浮卡立刻取消关闭
    fireEvent.mouseLeave(screen.getByTestId("document-preview"));
    act(() => {
      vi.advanceTimersByTime(100);
    });
    fireEvent.mouseEnter(card);
    act(() => {
      vi.advanceTimersByTime(HOVER_CLOSE_DELAY_MS + 50);
    });
    expect(screen.getByTestId("concept-hover-card")).toBeTruthy();

    // 3. 移出浮卡 180ms 后关闭
    fireEvent.mouseLeave(card);
    act(() => {
      vi.advanceTimersByTime(HOVER_CLOSE_DELAY_MS + 20);
    });
    expect(screen.queryByTestId("concept-hover-card")).toBeNull();

    // 4. 点击待确认概念词 → 0ms 立即显示且置 pinned=true，点「确认并落盘」1 击直调 confirmConcept
    vi.useRealTimers();
    fireEvent.click(pendingPill);
    const pinnedCard = await screen.findByTestId("concept-hover-card");
    expect(pinnedCard.dataset.pinned).toBe("true");
    expect(pinnedCard.dataset.conceptKind).toBe("pending");

    const confirmBtn = await screen.findByTestId("hover-card-confirm-btn");
    fireEvent.click(confirmBtn);
    await waitFor(() => {
      expect(apiClient.confirmConcept).toHaveBeenCalledTimes(1);
    });
  });

  it("renders primary 1-click stash button for unmatched selection in SelectionToolbar", async () => {
    const onStash = vi.fn();
    const onClose = vi.fn();
    const user = userEvent.setup();

    render(
      <AntApp>
        <SelectionToolbar
          anchor={{
            text: "令牌桶",
            lineNo: 2,
            excerpt: "网关使用令牌桶限流。",
            rect: { left: 100, top: 100, right: 160, bottom: 120, width: 60, height: 20 },
            containerLeft: 40,
            containerRight: 800,
          }}
          existingConcepts={[]}
          onClose={onClose}
          onStashSelection={onStash}
          onCreateConcept={vi.fn()}
          onInspectExistingConcept={vi.fn()}
          onLinkExistingConcept={vi.fn()}
        />
      </AntApp>,
    );

    const stashBtn = screen.getByTestId("selection-stash-pending-btn");
    await user.click(stashBtn);
    expect(onStash).toHaveBeenCalledWith({
      text: "令牌桶",
      lineNo: 2,
      excerpt: "网关使用令牌桶限流。",
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renders centralized pending relations with cascade confirm for ready endpoints and disabled hint for incomplete endpoints", async () => {
    vi.mocked(apiClient.listPendingRelations).mockResolvedValue({
      total: 2,
      items: [
        {
          pending_rel_id: "pr-1",
          run_id: "run-1",
          source_ref_kind: "concept",
          source_ref: KAFKA_CONCEPT_ID,
          source_name: "Apache Kafka",
          target_ref_kind: "pending",
          target_ref: "背压机制",
          target_name: "背压机制",
          relation_type: "PAIRS_WITH",
          rationale: "共同保障流式吞吐稳定性。",
          evidence: [],
          created_at: "2026-12-06T00:00:00Z",
          source_ready_to_confirm: true,
          target_ready_to_confirm: true,
        },
        {
          pending_rel_id: "pr-2",
          run_id: "run-1",
          source_ref_kind: "concept",
          source_ref: KAFKA_CONCEPT_ID,
          source_name: "Apache Kafka",
          target_ref_kind: "pending",
          target_ref: "空白词",
          target_name: "空白词",
          relation_type: "RELATED_TO",
          rationale: "提及关联。",
          evidence: [],
          created_at: "2026-12-06T00:00:00Z",
          source_ready_to_confirm: true,
          target_ready_to_confirm: false,
        },
      ],
    });
    vi.mocked(apiClient.confirmPendingRelation).mockResolvedValue({
      relation: {
        id: "rel-1",
        source_id: KAFKA_CONCEPT_ID,
        target_id: "c-bp",
        relation_type: "PAIRS_WITH",
        rationale: "共同保障流式吞吐稳定性。",
        assertion_origin: "ai_confirmed",
        certification: "certified",
        evidence: [],
        lifecycle: "active",
        ontology_version: 2,
        created_at: "2026-12-06T00:00:00Z",
      },
      confirmed_concepts: [buildCertifiedDetail().concept],
      ontology_version: 2,
    });

    const qc = createInteractiveQueryClient();
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <CentralPendingRelationsPanel enabled onOpenPending={vi.fn()} onOpenConcept={vi.fn()} />
        </AntApp>
      </QueryClientProvider>,
    );

    const cascadeBtn = await screen.findByTestId("btn-cascade-confirm-pending-relation");
    const incompleteBtn = screen.getByTestId("btn-pending-relation-incomplete");
    expect((incompleteBtn as HTMLButtonElement).disabled).toBe(true);

    await user.click(cascadeBtn);
    const okBtns = await screen.findAllByRole("button", { name: /关\s*联/ });
    await user.click(okBtns[okBtns.length - 1]!);

    await waitFor(() => {
      expect(apiClient.confirmPendingRelation).toHaveBeenCalledWith("pr-1", {
        cascade_confirm_endpoints: true,
      });
    });
  });
});
