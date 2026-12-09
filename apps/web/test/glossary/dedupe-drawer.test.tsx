// @vitest-environment happy-dom
import { DedupeCandidatesDrawer } from "@/features/glossary/DedupeCandidatesDrawer";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type { DedupeCandidate, DedupeRef, DedupeScanResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInteractiveQueryClient, setupDomShims } from "../helpers/ui-test-utils";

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
    scanDedupeCandidates: vi.fn(),
    acceptDedupeCandidate: vi.fn(),
    batchAcceptDedupeCandidates: vi.fn(),
    rejectDedupeCandidate: vi.fn(),
    fetchRelationSuggestions: vi.fn(),
    fetchRelationPreview: vi.fn(),
    acceptRelationSuggestion: vi.fn(),
    rejectRelationSuggestion: vi.fn(),
  },
}));

function buildRef(
  overrides: Partial<DedupeRef> & Pick<DedupeRef, "ref_kind" | "ref_id" | "name">,
): DedupeRef {
  return {
    domain_ids: ["d-1"],
    domain_names: ["消息队列"],
    aliases: [],
    summary: "",
    owner_user_id: null,
    author_label: null,
    evidence_count: 0,
    evidence_preview: [],
    ...overrides,
  };
}

const FP_CLEAN = "fp-kafka-stream";
const FP_AMBIGUOUS = "fp-ai-ml";
const FP_CROSS_DOMAIN = "fp-pipeline-cross";

const CLEAN_CANDIDATE: DedupeCandidate = {
  fingerprint: FP_CLEAN,
  left_ref: buildRef({
    ref_kind: "pending",
    ref_id: "pk-kafka",
    name: "Kafka",
    author_label: "张三（平台组 · 架构师）",
    evidence_count: 2,
    evidence_preview: [
      {
        document_id: "doc-1",
        relative_path: "notes/kafka.md",
        locator: "L12",
        excerpt: "Kafka 顺序写盘",
      },
    ],
  }),
  right_ref: buildRef({
    ref_kind: "concept",
    ref_id: "c-kafka-stream",
    name: "Kafka Streams",
    evidence_count: 1,
    evidence_preview: [
      {
        document_id: "doc-2",
        relative_path: "notes/streams.md",
        locator: "L3",
        excerpt: "流处理组件",
      },
    ],
  }),
  match_reason: "exact_norm",
  score: 0.92,
  ambiguous: false,
  ambiguity_reasons: [],
  cross_author: false,
  cross_domain: false,
  recommended_action: "merge_pending_pair",
  requires_steward_approval: false,
};

const AMBIGUOUS_CANDIDATE: DedupeCandidate = {
  fingerprint: FP_AMBIGUOUS,
  left_ref: buildRef({ ref_kind: "pending", ref_id: "pk-ai", name: "AI" }),
  right_ref: buildRef({ ref_kind: "pending", ref_id: "pk-ml", name: "ML" }),
  match_reason: "fts_neighbor",
  score: 0.55,
  ambiguous: true,
  ambiguity_reasons: ["short_english_term"],
  cross_author: true,
  cross_domain: false,
  recommended_action: "merge_pending_pair",
  requires_steward_approval: true,
};

// 返工轮 2：跨知识域歧义候选（分项文案第二句式的夹具覆盖）
const CROSS_DOMAIN_CANDIDATE: DedupeCandidate = {
  ...AMBIGUOUS_CANDIDATE,
  fingerprint: FP_CROSS_DOMAIN,
  left_ref: buildRef({ ref_kind: "concept", ref_id: "c-pipe-a", name: "数据管道" }),
  right_ref: buildRef({
    ref_kind: "concept",
    ref_id: "c-pipe-b",
    name: "数据管道",
    domain_ids: ["d-2"],
    domain_names: ["数据工程"],
  }),
  match_reason: "exact_norm",
  score: 1,
  ambiguous: true,
  ambiguity_reasons: ["cross_domain"],
  cross_domain: true,
  requires_steward_approval: true,
};

const SCAN_RESPONSE: DedupeScanResponse = {
  items: [CLEAN_CANDIDATE, AMBIGUOUS_CANDIDATE, CROSS_DOMAIN_CANDIDATE],
  total: 3,
  ambiguous_count: 2,
  scanned_at: "2026-12-09T00:00:00Z",
};

function renderDrawer(open = true) {
  const qc = createInteractiveQueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <AntApp>
        <ToastApiBinding />
        <DedupeCandidatesDrawer open={open} onClose={vi.fn()} />
      </AntApp>
    </QueryClientProvider>,
  );
}

describe("M23 DedupeCandidatesDrawer", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders honest states: loading spinner, error with retry, and true empty", async () => {
    vi.mocked(apiClient.scanDedupeCandidates).mockRejectedValue(
      new Error("无法连接本地服务，请确认服务正在运行后重试。"),
    );
    renderDrawer();
    expect(screen.getByTestId("dedupe-drawer")).not.toBeNull();
    expect(screen.queryByTestId("dedupe-candidate-row")).toBeNull();

    const errorState = await screen.findByTestId("dedupe-scan-error");
    expect(errorState).not.toBeNull();
    expect(screen.queryByText("暂无待处理的去重候选")).toBeNull();

    vi.mocked(apiClient.scanDedupeCandidates).mockResolvedValue({
      items: [],
      total: 0,
      ambiguous_count: 0,
      scanned_at: "2026-12-09T00:00:00Z",
    });
    const user = userEvent.setup();
    await user.click(screen.getByTestId("dedupe-scan-error-retry"));
    expect(await screen.findByText("暂无待处理的去重候选")).not.toBeNull();
    expect(screen.queryByTestId("dedupe-candidate-row")).toBeNull();
  });

  it("disables batch merge and per-row merge for ambiguous rows and shows the warning alert", async () => {
    vi.mocked(apiClient.scanDedupeCandidates).mockResolvedValue(SCAN_RESPONSE);
    const user = userEvent.setup();
    renderDrawer();

    const rows = await screen.findAllByTestId("dedupe-candidate-row");
    expect(rows).toHaveLength(3);
    expect(screen.getAllByText("名称归一匹配")).toHaveLength(2);
    expect(screen.getByText("近邻召回")).not.toBeNull();

    // 歧义候选：复选框恒禁用、未展开证据前单条合并锁定、警示文案出镜；展开证据对比后单条解锁而批量复选框仍禁用
    const ambiguousCheckbox = screen.getByTestId(`checkbox-candidate-${FP_AMBIGUOUS}`);
    expect((ambiguousCheckbox as HTMLInputElement).disabled).toBe(true);
    expect(
      (screen.getByTestId(`btn-merge-candidate-${FP_AMBIGUOUS}`) as HTMLButtonElement).disabled,
    ).toBe(true);
    // 返工轮 2：歧义提示按真实命中原因分项人话展示（短词 / 跨域各显其因）
    expect(screen.getByText("短英文词易撞义，禁批量合并，请展开对比后逐条裁决")).not.toBeNull();
    expect(screen.getByText("两端不在同一知识域，禁批量合并，请展开对比后逐条裁决")).not.toBeNull();
    await user.click(screen.getByTestId(`btn-toggle-evidence-${FP_AMBIGUOUS}`));
    expect(
      (screen.getByTestId(`btn-merge-candidate-${FP_AMBIGUOUS}`) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect((ambiguousCheckbox as HTMLInputElement).disabled).toBe(true);

    // 未选中时批量合并禁用；选中非歧义候选后解锁
    const batchButton = screen.getByTestId("btn-batch-merge-dedupe") as HTMLButtonElement;
    expect(batchButton.disabled).toBe(true);
    expect(screen.getByText("已选 0")).not.toBeNull();
    await user.click(screen.getByTestId(`checkbox-candidate-${FP_CLEAN}`));
    expect((screen.getByTestId("btn-batch-merge-dedupe") as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(screen.getByText("已选 1")).not.toBeNull();
  });

  it("batch merge sends only non-ambiguous items and surfaces applied/queued counts in toast", async () => {
    vi.mocked(apiClient.scanDedupeCandidates).mockResolvedValue(SCAN_RESPONSE);
    vi.mocked(apiClient.batchAcceptDedupeCandidates).mockResolvedValue({
      results: [
        {
          queued: true,
          fingerprint: FP_CLEAN,
        },
      ],
      applied_count: 1,
      queued_count: 1,
    });
    const user = userEvent.setup();
    renderDrawer();

    await user.click(await screen.findByTestId(`checkbox-candidate-${FP_CLEAN}`));
    await user.click(screen.getByTestId("btn-batch-merge-dedupe"));

    await waitFor(() => {
      expect(apiClient.batchAcceptDedupeCandidates).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(apiClient.batchAcceptDedupeCandidates).mock.calls[0]?.[0]).toEqual({
      items: [
        {
          fingerprint: FP_CLEAN,
          left_ref_kind: "pending",
          left_ref_id: "pk-kafka",
          right_ref_kind: "concept",
          right_ref_id: "c-kafka-stream",
        },
      ],
    });
    expect(apiClient.acceptDedupeCandidate).not.toHaveBeenCalled();

    const toastNode = await screen.findByTestId("app-toast");
    expect(toastNode.textContent).toContain("已合并 1 条");
    expect(toastNode.textContent).toContain("1 条转维护者审批");

    // 202 转审批的行打「已转维护者审批」中性点标
    expect(await screen.findByText("已转维护者审批")).not.toBeNull();
    // 采纳后重扫描刷新
    await waitFor(() => {
      expect(apiClient.scanDedupeCandidates).toHaveBeenCalledTimes(2);
    });
  });

  it("requires Popconfirm confirmation before permanently ignoring a candidate", async () => {
    vi.mocked(apiClient.scanDedupeCandidates).mockResolvedValue(SCAN_RESPONSE);
    vi.mocked(apiClient.rejectDedupeCandidate).mockResolvedValue({
      rejected: true,
      fingerprint: FP_CLEAN,
      entry: {
        kind: "concept",
        fingerprint: FP_CLEAN,
        rejected_at: "2026-12-09T00:00:00Z",
      },
    });
    const user = userEvent.setup();
    renderDrawer();

    await screen.findByTestId(`btn-ignore-candidate-${FP_CLEAN}`);
    await user.click(screen.getByTestId(`btn-ignore-candidate-${FP_CLEAN}`));

    // 未确认前绝不发写请求
    expect(apiClient.rejectDedupeCandidate).not.toHaveBeenCalled();
    expect(await screen.findByText("确认永久忽略该候选？")).not.toBeNull();
    expect(screen.getByText(/不可恢复/)).not.toBeNull();

    await user.click(await screen.findByRole("button", { name: "确认忽略" }));
    await waitFor(() => {
      expect(apiClient.rejectDedupeCandidate).toHaveBeenCalledWith({
        fingerprint: FP_CLEAN,
        left_ref_kind: "pending",
        left_ref_id: "pk-kafka",
        right_ref_kind: "concept",
        right_ref_id: "c-kafka-stream",
      });
    });
    const toastNode = await screen.findByTestId("app-toast");
    expect(toastNode.textContent).toContain("以后不会再出现");
  });

  it("expands evidence preview with relative_path and locator per item", async () => {
    vi.mocked(apiClient.scanDedupeCandidates).mockResolvedValue(SCAN_RESPONSE);
    const user = userEvent.setup();
    renderDrawer();

    expect(await screen.findByTestId(`btn-toggle-evidence-${FP_CLEAN}`)).not.toBeNull();
    expect(screen.queryByText("notes/kafka.md")).toBeNull();

    await user.click(screen.getByTestId(`btn-toggle-evidence-${FP_CLEAN}`));
    expect(screen.getByText("notes/kafka.md")).not.toBeNull();
    expect(screen.getByText("L12")).not.toBeNull();
    expect(screen.getByText("Kafka 顺序写盘")).not.toBeNull();
  });
});
