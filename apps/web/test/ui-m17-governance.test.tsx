// @vitest-environment happy-dom
import { AppTopBar } from "@/components/shell/AppTopBar";
import { ConceptRecordsTab } from "@/features/glossary/ConceptRecordsTab";
import {
  MergeConflictDiffView,
  ProposalReviewDrawer,
  ProposalsInboxView,
} from "@/features/governance";
import { apiClient } from "@/lib/api-client";
import {
  CHANGES_ACTIVE_INTERVAL_MS,
  CHANGES_ERROR_INTERVAL_MS,
  CHANGES_HIDDEN_INTERVAL_MS,
  CHANGES_POLL_INTERVAL_MS,
  useChangesPoller,
} from "@/lib/changes-poller";
import { ToastApiBinding } from "@/lib/toast";
import type {
  ChangeProposal,
  ConceptActivityResponse,
  ListProposalsResponse,
} from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Alert, App as AntApp, Button } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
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
    listGovernanceProposals: vi.fn(),
    createGovernanceProposal: vi.fn(),
    approveGovernanceProposal: vi.fn(),
    rejectGovernanceProposal: vi.fn(),
    withdrawGovernanceProposal: vi.fn(),
    fetchChangesSince: vi.fn(),
    getConceptActivity: vi.fn(),
    listDomains: vi.fn(async () => ({ domains: [], ontology_version: 1 })),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
  },
}));

const BASE_PROPOSAL: ChangeProposal = {
  proposal_id: "prop-1",
  target_kind: "concept",
  target_id: "c-kafka",
  action_id: "concept.update",
  risk_tier: "L2",
  submitter_user_id: "u-alice",
  submitter_name: "Alice",
  assignee_steward_ids: ["u-steward"],
  base_file_sha256: "sha-base-1",
  base_snapshot: { name: "Kafka", summary: "旧简介" },
  patch_payload: { name: "Kafka", summary: "分布式事件流平台" },
  conflict_fields: ["summary"],
  status: "pending",
  reviewer_user_id: null,
  review_comment: "",
  created_at: "2026-12-07T10:00:00Z",
  resolved_at: null,
};

const STEWARD_PROPOSAL: ChangeProposal = {
  ...BASE_PROPOSAL,
  proposal_id: "prop-2",
  submitter_user_id: "u-bob",
  submitter_name: "Bob",
  patch_payload: { name: "Flink", summary: "实时计算引擎" },
  conflict_fields: ["summary", "aliases"],
};

const SUPERSEDED_PROPOSAL: ChangeProposal = {
  ...STEWARD_PROPOSAL,
  proposal_id: "prop-3",
  status: "superseded",
};

function renderWithProviders(ui: React.ReactElement) {
  const qc = createInteractiveQueryClient();
  return {
    qc,
    ...render(
      <QueryClientProvider client={qc}>
        <AntApp>
          <ToastApiBinding />
          {ui}
        </AntApp>
      </QueryClientProvider>,
    ),
  };
}

describe("v2.0 M17 协同治理与增量轮询前端单测", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await flushModalMotion();
    cleanup();
  });

  it("ProposalsInboxView 渲染我的提案与待我审阅，支持撤回本人提案", async () => {
    const mineRes: ListProposalsResponse = {
      items: [BASE_PROPOSAL],
      pending_mine_count: 1,
      pending_steward_count: 1,
    };
    const stewardRes: ListProposalsResponse = {
      items: [STEWARD_PROPOSAL],
      pending_mine_count: 1,
      pending_steward_count: 1,
    };
    vi.mocked(apiClient.listGovernanceProposals).mockImplementation(async (q) =>
      q?.scope === "steward_queue" ? stewardRes : mineRes,
    );
    vi.mocked(apiClient.withdrawGovernanceProposal).mockResolvedValue({
      proposal: { ...BASE_PROPOSAL, status: "withdrawn" },
    });

    const user = userEvent.setup();
    renderWithProviders(<ProposalsInboxView />);

    expect(await screen.findByTestId("my-proposal-item-prop-1")).not.toBeNull();
    expect(screen.getByTestId("my-proposal-item-prop-1").textContent).toContain("中风险");
    expect(screen.getByTestId("my-proposal-item-prop-1").textContent).not.toContain("·");
    expect(screen.getByTestId("my-proposal-item-prop-1").querySelector(".ant-tag")).toBeNull();
    await user.click(screen.getByTestId("btn-withdraw-prop-1"));

    await waitFor(() => {
      expect(apiClient.withdrawGovernanceProposal).toHaveBeenCalledWith("prop-1");
    });

    await user.click(screen.getByTestId("tab-steward-queue"));
    const stewardItem = await screen.findByTestId("steward-proposal-item-prop-2");
    expect(stewardItem).not.toBeNull();
    expect(stewardItem.textContent).toContain("中风险");
    expect(stewardItem.textContent).not.toContain("·");
    expect(stewardItem.querySelector(".ant-tag")).toBeNull();
  });

  it("ProposalReviewDrawer 支持 Steward 批准与驳回，并在 superseded 时拦截审批", async () => {
    vi.mocked(apiClient.approveGovernanceProposal).mockResolvedValue({
      proposal: { ...STEWARD_PROPOSAL, status: "approved" },
    });
    vi.mocked(apiClient.rejectGovernanceProposal).mockResolvedValue({
      proposal: { ...STEWARD_PROPOSAL, status: "rejected" },
    });

    const user = userEvent.setup();
    const onClose = vi.fn();
    const { rerender } = renderWithProviders(
      <ProposalReviewDrawer proposal={STEWARD_PROPOSAL} mode="steward" onClose={onClose} />,
    );

    const drawer = await screen.findByTestId("proposal-review-drawer");
    expect(drawer).not.toBeNull();
    expect(drawer.textContent).toContain("变更前");
    expect(drawer.textContent).toContain("旧简介");
    expect(drawer.textContent).toContain("变更后");
    expect(drawer.textContent).toContain("实时计算引擎");
    expect(screen.getByTestId("proposal-drawer-risk-tier").textContent).toBe("中风险");
    expect(drawer.querySelector(".ant-tag")).toBeNull();

    await user.type(screen.getByTestId("proposal-review-comment"), "同意合并");
    await user.click(screen.getByTestId("btn-approve-proposal"));

    await waitFor(() => {
      expect(apiClient.approveGovernanceProposal).toHaveBeenCalledWith("prop-2", {
        comment: "同意合并",
      });
    });

    rerender(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <AntApp>
          <ToastApiBinding />
          <ProposalReviewDrawer proposal={STEWARD_PROPOSAL} mode="steward" onClose={onClose} />
        </AntApp>
      </QueryClientProvider>,
    );
    await user.click(screen.getByTestId("btn-reject-proposal"));
    // 驳回需经 Popconfirm 二次确认，取消前不发请求
    expect(apiClient.rejectGovernanceProposal).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: /确认驳回/ }));
    await waitFor(() => {
      expect(apiClient.rejectGovernanceProposal).toHaveBeenCalledWith("prop-2", {
        comment: "同意合并",
      });
    });

    rerender(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <AntApp>
          <ToastApiBinding />
          <ProposalReviewDrawer proposal={SUPERSEDED_PROPOSAL} mode="steward" onClose={onClose} />
        </AntApp>
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId("proposal-superseded-alert")).not.toBeNull();
    expect(screen.queryByTestId("btn-approve-proposal")).toBeNull();
  });

  it("MergeConflictDiffView 展示 409 冲突字段并支持一键转提案", async () => {
    vi.mocked(apiClient.createGovernanceProposal).mockResolvedValue({
      queued: true,
      proposal: BASE_PROPOSAL,
    });
    const onCreated = vi.fn();
    const user = userEvent.setup();

    renderWithProviders(
      <MergeConflictDiffView
        conceptId="c-kafka"
        conceptName="Kafka"
        conflictFields={["summary", "aliases"]}
        baseFileSha256="sha-base-1"
        baseSnapshot={{ summary: "旧简介" }}
        patchPayload={{ summary: "新简介" }}
        onProposalCreated={onCreated}
      />,
    );

    expect(screen.getByTestId("conflict-field-summary")).not.toBeNull();
    expect(screen.getByTestId("conflict-field-aliases")).not.toBeNull();

    await user.type(screen.getByTestId("input-conflict-proposal-comment"), "补充架构说明");
    await user.click(screen.getByTestId("btn-convert-to-proposal"));

    await waitFor(() => {
      expect(apiClient.createGovernanceProposal).toHaveBeenCalledWith({
        target_kind: "concept",
        target_id: "c-kafka",
        action_id: "concept.update",
        base_file_sha256: "sha-base-1",
        base_snapshot: { summary: "旧简介" },
        patch_payload: { summary: "新简介" },
        conflict_fields: ["summary", "aliases"],
        comment: "补充架构说明",
      });
      expect(onCreated).toHaveBeenCalledWith(BASE_PROPOSAL);
    });
  });

  it("changes-poller 默认 1500ms 轮询外部变更", async () => {
    vi.useFakeTimers();
    vi.mocked(apiClient.fetchChangesSince)
      .mockResolvedValueOnce({ cursor: 0, latest_cursor: 10, changes: [] })
      .mockResolvedValueOnce({ cursor: 10, latest_cursor: 10, changes: [] });

    function DefaultPollerHarness() {
      useChangesPoller({ isDirty: () => false });
      return null;
    }

    try {
      renderWithProviders(<DefaultPollerHarness />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(apiClient.fetchChangesSince).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(CHANGES_POLL_INTERVAL_MS);
      });
      expect(apiClient.fetchChangesSince).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("changes-poller 连续变化加速、隐藏退避", async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    vi.mocked(apiClient.fetchChangesSince)
      .mockResolvedValueOnce({ cursor: 0, latest_cursor: 10, changes: [] })
      .mockResolvedValueOnce({ cursor: 10, latest_cursor: 11, changes: [] })
      .mockResolvedValueOnce({ cursor: 11, latest_cursor: 12, changes: [] })
      .mockResolvedValue({ cursor: 12, latest_cursor: 12, changes: [] });

    function PollerHarness() {
      useChangesPoller({ isDirty: () => false });
      return null;
    }

    try {
      renderWithProviders(<PollerHarness />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(apiClient.fetchChangesSince).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(CHANGES_POLL_INTERVAL_MS);
      });
      expect(apiClient.fetchChangesSince).toHaveBeenCalledTimes(2);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(CHANGES_POLL_INTERVAL_MS);
      });
      expect(apiClient.fetchChangesSince).toHaveBeenCalledTimes(3);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(CHANGES_ACTIVE_INTERVAL_MS);
      });
      expect(apiClient.fetchChangesSince).toHaveBeenCalledTimes(4);

      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(CHANGES_ACTIVE_INTERVAL_MS);
      });
      expect(apiClient.fetchChangesSince).toHaveBeenCalledTimes(4);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(CHANGES_HIDDEN_INTERVAL_MS - CHANGES_ACTIVE_INTERVAL_MS);
      });
      expect(apiClient.fetchChangesSince).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("changes-poller 请求进行中的唤醒不重复调度，卸载后停止", async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    type FetchChangesResult = Awaited<ReturnType<typeof apiClient.fetchChangesSince>>;
    let resolveBaseline!: (value: FetchChangesResult) => void;
    vi.mocked(apiClient.fetchChangesSince)
      .mockImplementationOnce(
        () =>
          new Promise<FetchChangesResult>((resolve) => {
            resolveBaseline = resolve;
          }),
      )
      .mockResolvedValueOnce({ cursor: 0, latest_cursor: 10, changes: [] })
      .mockResolvedValue({ cursor: 10, latest_cursor: 10, changes: [] });

    function PollerHarness() {
      useChangesPoller({ isDirty: () => false });
      return null;
    }

    try {
      renderWithProviders(<PollerHarness />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(apiClient.fetchChangesSince).toHaveBeenCalledTimes(1);

      await act(async () => {
        window.dispatchEvent(new Event("online"));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(apiClient.fetchChangesSince).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveBaseline({ cursor: 0, latest_cursor: 10, changes: [] });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(apiClient.fetchChangesSince).toHaveBeenCalledTimes(2);

      cleanup();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(CHANGES_POLL_INTERVAL_MS * 2);
      });
      expect(apiClient.fetchChangesSince).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("changes-poller 成功响应后立即退出错误退避", async () => {
    vi.useFakeTimers();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    const callTimes: number[] = [];
    let callIndex = 0;
    vi.mocked(apiClient.fetchChangesSince).mockImplementation(async () => {
      callTimes.push(Date.now());
      callIndex += 1;
      if (callIndex === 1) {
        return { cursor: 0, latest_cursor: 10, changes: [] };
      }
      if (callIndex === 2) {
        throw new Error("network unavailable");
      }
      if (callIndex === 3) {
        return { cursor: 10, latest_cursor: 11, changes: [] };
      }
      if (callIndex === 4) {
        return { cursor: 11, latest_cursor: 12, changes: [] };
      }
      return { cursor: 12, latest_cursor: 12, changes: [] };
    });

    function PollerHarness() {
      useChangesPoller({ isDirty: () => false });
      return null;
    }

    try {
      renderWithProviders(<PollerHarness />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9_800);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(callTimes).toHaveLength(5);
      expect(callTimes[1]! - callTimes[0]!).toBe(CHANGES_POLL_INTERVAL_MS);
      expect(callTimes[2]! - callTimes[1]!).toBeGreaterThanOrEqual(CHANGES_ERROR_INTERVAL_MS);
      expect(callTimes[3]! - callTimes[2]!).toBe(CHANGES_POLL_INTERVAL_MS);
      expect(callTimes[4]! - callTimes[3]!).toBe(CHANGES_ACTIVE_INTERVAL_MS);
    } finally {
      vi.useRealTimers();
    }
  });

  it("changes-poller 在脏表单态不覆盖用户输入，仅展示远端变更刷新提示条", async () => {
    let dirtyFlag = true;
    let callCount = 0;
    vi.mocked(apiClient.fetchChangesSince).mockImplementation(async () => {
      callCount += 1;
      if (callCount === 1) {
        return { cursor: 0, latest_cursor: 10, changes: [] };
      }
      return {
        cursor: 10,
        latest_cursor: 11,
        changes: [
          {
            id: 11,
            family: "concept",
            entity_id: "c-kafka",
            updated_at: "2026-12-07T10:05:00Z",
          },
        ],
      };
    });

    function PollerHarness() {
      const { hasRemoteChanges, refreshNow, pollOnce } = useChangesPoller({
        intervalMs: 60_000,
        isDirty: () => dirtyFlag,
      });
      return (
        <div>
          <Button onClick={() => void pollOnce()} data-testid="btn-manual-poll">
            轮询
          </Button>
          {hasRemoteChanges ? (
            <div data-testid="remote-changes-banner">
              <Alert
                banner
                type="info"
                title="远端有新变更，点击刷新"
                action={
                  <Button
                    size="small"
                    type="link"
                    onClick={() => void refreshNow()}
                    data-testid="btn-refresh-remote"
                  >
                    立即刷新
                  </Button>
                }
              />
            </div>
          ) : null}
        </div>
      );
    }

    const { qc } = renderWithProviders(<PollerHarness />);
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const user = userEvent.setup();

    await waitFor(() => {
      expect(apiClient.fetchChangesSince).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId("remote-changes-banner")).toBeNull();

    // 脏表单状态下检测到远端新变更：不调用 invalidateQueries，展示提示条
    await act(async () => {
      await user.click(screen.getByTestId("btn-manual-poll"));
    });

    expect(await screen.findByTestId("remote-changes-banner")).not.toBeNull();
    expect(invalidateSpy).not.toHaveBeenCalled();

    // 用户点击立即刷新后清除提示条并触发刷新
    dirtyFlag = false;
    await user.click(screen.getByTestId("btn-refresh-remote"));
    await waitFor(() => {
      expect(screen.queryByTestId("remote-changes-banner")).toBeNull();
      expect(invalidateSpy).toHaveBeenCalledTimes(1);
    });
  });

  it("ConceptRecordsTab 友好渲染 3-Way 自动合并与提案生命周期事件", async () => {
    const activityRes: ConceptActivityResponse = {
      events: [
        {
          event_id: "ev-1",
          target_kind: "concept",
          target_id: "c-kafka",
          actor_user_id: "u-alice",
          actor_display: "Alice",
          event_type: "concept.auto_merged",
          summary: "自动合并了非冲突字段更新",
          payload: { auto_merged_fields: ["tags"] },
          created_at: "2026-12-07T10:00:00Z",
        },
        {
          event_id: "ev-2",
          target_kind: "concept",
          target_id: "c-kafka",
          actor_user_id: "u-steward",
          actor_display: "Steward",
          event_type: "proposal.approved",
          summary: "批准了简介修改提案",
          payload: { conflict_fields: ["summary"] },
          created_at: "2026-12-07T10:02:00Z",
        },
      ],
    };
    vi.mocked(apiClient.getConceptActivity).mockResolvedValue(activityRes);

    renderWithProviders(<ConceptRecordsTab conceptId="c-kafka" />);

    expect(await screen.findByTestId("concept-activity-tab")).not.toBeNull();
    expect(screen.getByText("3-Way 自动合并")).not.toBeNull();
    expect(screen.getByText("批准变更申请")).not.toBeNull();
    expect(screen.getByText("标签")).not.toBeNull();
    expect(screen.getByText("简介")).not.toBeNull();
  });

  it("AppTopBar 展示治理待办角标并支持点击跳转", async () => {
    const onOpenGovernance = vi.fn();
    const user = userEvent.setup();

    renderWithProviders(
      <AppTopBar
        breadcrumbs={[{ label: "概念库" }]}
        onBrandClick={vi.fn()}
        onOpenGlobalSearch={vi.fn()}
        governancePendingCount={3}
        onOpenGovernance={onOpenGovernance}
        themeMode="light"
        resolvedDark={false}
        onToggleTheme={vi.fn()}
      />,
    );

    const badgeBtn = screen.getByTestId("top-governance-badge");
    expect(badgeBtn).not.toBeNull();
    expect(screen.getByText("3")).not.toBeNull();

    await user.click(badgeBtn);
    expect(onOpenGovernance).toHaveBeenCalledTimes(1);
  });
});
