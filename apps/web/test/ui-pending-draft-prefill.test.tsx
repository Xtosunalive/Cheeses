// @vitest-environment happy-dom
import { PendingConceptDetail } from "@/features/glossary/PendingConceptDetail";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type { PendingConceptDetailResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInteractiveQueryClient, setupDomShims } from "./helpers/ui-test-utils";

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
    getPendingConceptDetail: vi.fn(),
    confirmConcept: vi.fn(),
    rejectConcept: vi.fn(),
    listDomains: vi.fn(),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
  },
}));

const LLM_PENDING_WITH_DRAFTS: PendingConceptDetailResponse = {
  pending_key: "退避重试",
  name: "退避重试",
  certification: "pending",
  draft_summary: "按递增间隔重试失败请求以保护下游系统的容错策略。",
  draft_key_points: ["配合死信队列隔离异常消息", "降低下游数据库瞬时压力"],
  draft_properties: { 适用场景: "异步消费", 重试策略: "指数退避" },
  ready_to_confirm: true,
  evidence: [
    {
      document_id: "doc-msg",
      relative_path: "notes/messaging.md",
      content_hash: "sha256:msg",
      locator: "L9",
      excerpt: "同时配合退避重试机制降低下游数据库压力。",
      source_exists: true,
      source_status: "synced",
    },
  ],
};

const WIKILINK_PENDING_EMPTY: PendingConceptDetailResponse = {
  pending_key: "空白双链词",
  name: "空白双链词",
  certification: "pending",
  ready_to_confirm: false,
  evidence: [
    {
      document_id: "doc-msg",
      relative_path: "notes/messaging.md",
      content_hash: "sha256:msg",
      locator: "L3",
      excerpt: "提及 [[空白双链词]]。",
      source_exists: true,
      source_status: "synced",
    },
  ],
};

describe("v1.4 M14a PendingConceptDetail 草稿要点与自由属性全量预填", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("prefills draft_summary, draft_key_points, and draft_properties and allows immediate confirmation", async () => {
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(LLM_PENDING_WITH_DRAFTS);
    vi.mocked(apiClient.confirmConcept).mockResolvedValue({
      concept: {
        id: "c-retry",
        name: "退避重试",
        summary: LLM_PENDING_WITH_DRAFTS.draft_summary!,
        key_points: LLM_PENDING_WITH_DRAFTS.draft_key_points!,
        aliases: [],
        tags: [],
        domain_ids: ["default"],
        properties: LLM_PENDING_WITH_DRAFTS.draft_properties!,
        certification: "certified",
        lifecycle: "active",
        format_status: "valid",
        note_path: "concepts/退避重试.md",
        ontology_version: 2,
        evidence: [],
      },
      file_sha256: "sha256:retry",
      ontology_version: 2,
    });

    const onConfirmed = vi.fn();
    const qc = createInteractiveQueryClient();
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <PendingConceptDetail
            pendingKey="退避重试"
            onConfirmed={onConfirmed}
            onRejected={vi.fn()}
            onOpenDocument={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    const kp0 = (await screen.findByTestId("keypoint-input-0")) as HTMLInputElement;
    const kp1 = screen.getByTestId("keypoint-input-1") as HTMLInputElement;
    expect(screen.getByTestId("pending-key-points-collapse")).not.toBeNull();
    expect(kp0.value).toBe("配合死信队列隔离异常消息");
    expect(kp1.value).toBe("降低下游数据库瞬时压力");
    expect(screen.getByTestId("pending-properties-collapse").textContent).toContain("自由属性");
    expect(screen.getByTestId("property-key-0")).not.toBeNull();

    // 不手填任何字段，直接点「确认并落盘」即可把预填的要点与自由属性一次性提交
    await user.click(screen.getByTestId("btn-confirm-concept"));
    await waitFor(() => {
      expect(apiClient.confirmConcept).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(apiClient.confirmConcept).mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        pending_key: "退避重试",
        name: "退避重试",
        summary: "按递增间隔重试失败请求以保护下游系统的容错策略。",
        key_points: ["配合死信队列隔离异常消息", "降低下游数据库瞬时压力"],
        properties: { 适用场景: "异步消费", 重试策略: "指数退避" },
      }),
    );
    expect(onConfirmed).toHaveBeenCalledWith("c-retry");
  });

  it("falls back to one empty key point input when draft_key_points is absent", async () => {
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(WIKILINK_PENDING_EMPTY);
    const qc = createInteractiveQueryClient();
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          <PendingConceptDetail
            pendingKey="空白双链词"
            onConfirmed={vi.fn()}
            onRejected={vi.fn()}
            onOpenDocument={vi.fn()}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    const collapse = await screen.findByTestId("pending-key-points-collapse");
    expect(screen.queryByTestId("keypoint-input-0")).toBeNull();
    await user.click(collapse);
    const kp0 = await screen.findByTestId("keypoint-input-0");
    expect((kp0 as HTMLInputElement).value).toBe("");
    expect(screen.queryByTestId("keypoint-input-1")).toBeNull();
    expect(screen.getByTestId("pending-properties-collapse").textContent).toContain("自由属性");
    expect(screen.queryByTestId("property-key-0")).toBeNull();
  });
});
