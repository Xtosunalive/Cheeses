// @vitest-environment happy-dom
import { RelationSuggestionsDrawer } from "@/features/glossary/RelationSuggestionsDrawer";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type {
  RelationPreviewResponse,
  RelationSuggestion,
  RelationSuggestionsResponse,
} from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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

const FP = "rel-kafka-flink";

const SUGGESTION: RelationSuggestion = {
  fingerprint: FP,
  source: {
    concept_id: "c-kafka",
    name: "Kafka",
    domain_ids: ["d-1"],
    domain_names: ["消息队列"],
    owner_user_id: "u-1",
    author_label: "张三（平台组 · 架构师）",
  },
  target: {
    concept_id: "c-flink",
    name: "Flink",
    domain_ids: ["d-2"],
    domain_names: ["流计算"],
    owner_user_id: "u-2",
    author_label: "李四（数据组 · 工程师）",
  },
  recommended_relation_type: "PAIRS_WITH",
  allowed_relation_types: ["PAIRS_WITH", "RELATED_TO"],
  cooccurrence: {
    score: 0.8,
    shared_doc_count: 2,
    shared_docs: [
      { document_id: "doc-1", relative_path: "notes/kafka.md", title: "Kafka 笔记" },
      { document_id: "doc-2", relative_path: "notes/flink.md", title: "Flink 笔记" },
    ],
  },
  topology: {
    score: 0.5,
    common_neighbor_count: 2,
    common_neighbor_names: ["流处理", "消息队列"],
    adamic_adar: 1.83,
  },
  combined_score: 0.7,
  rationale_draft: "两概念常在同一文档出现。",
  cross_author: true,
  cross_domain: false,
  requires_steward_approval: true,
};

const SUGGESTIONS_RESPONSE: RelationSuggestionsResponse = {
  items: [SUGGESTION],
  total: 1,
  allowed_relation_types: [
    { key: "PAIRS_WITH", display_name: "配合使用", acyclic: false },
    { key: "RELATED_TO", display_name: "一般相关", acyclic: false },
    { key: "BROADER", display_name: "属于", acyclic: true },
  ],
  scanned_at: "2026-12-09T00:00:00Z",
};

const PREVIEW_OK: RelationPreviewResponse = {
  proposed_edge: {
    source_id: "c-kafka",
    source_name: "Kafka",
    target_id: "c-flink",
    target_name: "Flink",
    relation_type: "PAIRS_WITH",
    is_new: true,
  },
  would_create_cycle: false,
  already_exists: false,
  relation_type_allowed: true,
  affected_nodes: [
    {
      concept_id: "c-kafka",
      name: "Kafka",
      role: "source",
      existing_degree: 3,
      delta_degree: 1,
    },
    {
      concept_id: "c-flink",
      name: "Flink",
      role: "target",
      existing_degree: 2,
      delta_degree: 1,
    },
  ],
  one_hop_edges: [
    {
      source_id: "c-kafka",
      source_name: "Kafka",
      target_id: "c-mq",
      target_name: "消息队列",
      relation_type: "BROADER",
      is_new: false,
    },
  ],
  cross_author: true,
  cross_domain: false,
  requires_steward_approval: true,
};

function renderDrawer(open = true) {
  const qc = createInteractiveQueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <AntApp>
        <ToastApiBinding />
        <RelationSuggestionsDrawer open={open} onClose={vi.fn()} />
      </AntApp>
    </QueryClientProvider>,
  );
}

describe("M23 RelationSuggestionsDrawer", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders suggestion row with separated dual scores and steward approval warning", async () => {
    vi.mocked(apiClient.fetchRelationSuggestions).mockResolvedValue(SUGGESTIONS_RESPONSE);
    renderDrawer();

    expect(await screen.findByTestId("relation-suggestion-row")).not.toBeNull();
    expect(screen.getByText("Kafka")).not.toBeNull();
    expect(screen.getByText("Flink")).not.toBeNull();
    // 双路得分严格分区 + 综合分独立
    expect(screen.getByText("文档共现分")).not.toBeNull();
    expect(screen.getByText("已确认边图拓扑分")).not.toBeNull();
    expect(screen.getByText("综合分")).not.toBeNull();
    expect(screen.getByText(/共同邻居 2/)).not.toBeNull();
    expect(screen.getByText(/Adamic-Adar 1.83/)).not.toBeNull();
    expect(screen.getByText(/共同文档 2/)).not.toBeNull();
    // 顶部裸数字计数（建议总数 + 可用关系类型数）
    expect(screen.getByText(/共 1 条建议/)).not.toBeNull();
    expect(screen.getByText(/可用关系类型 3/)).not.toBeNull();
    // 跨人警示
    expect(screen.getByText("涉及跨人或跨知识域，确认后将转目标知识域维护者审批")).not.toBeNull();
  });

  it("opens write-ahead preview with zero write calls; confirm unlocks only after preview data", async () => {
    vi.mocked(apiClient.fetchRelationSuggestions).mockResolvedValue(SUGGESTIONS_RESPONSE);
    vi.mocked(apiClient.acceptRelationSuggestion).mockResolvedValue({ queued: false });
    let resolvePreview!: (value: RelationPreviewResponse) => void;
    vi.mocked(apiClient.fetchRelationPreview).mockImplementation(
      () =>
        new Promise<RelationPreviewResponse>((resolve) => {
          resolvePreview = resolve;
        }),
    );
    const user = userEvent.setup();
    renderDrawer();

    await screen.findByTestId("relation-suggestion-row");
    expect(apiClient.fetchRelationPreview).not.toHaveBeenCalled();
    expect(apiClient.acceptRelationSuggestion).not.toHaveBeenCalled();

    await user.click(screen.getByTestId(`btn-preview-suggestion-${FP}`));

    // 预览是纯读：只发 preview GET，绝无 accept 写调用
    expect(apiClient.fetchRelationPreview).toHaveBeenCalledWith({
      source_id: "c-kafka",
      target_id: "c-flink",
      relation_type: "PAIRS_WITH",
    });
    expect(apiClient.acceptRelationSuggestion).not.toHaveBeenCalled();

    // 预览数据未返回前「确认并落盘」禁用（未预览不得落盘）
    expect((screen.getByTestId("btn-confirm-relation") as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      resolvePreview(PREVIEW_OK);
    });
    expect(await screen.findByTestId("relation-preview-card")).not.toBeNull();
    expect(screen.getByText(/若确认，将新增 1 条边：Kafka —配合使用→ Flink/)).not.toBeNull();
    expect(screen.getByText("受影响概念")).not.toBeNull();
    expect(screen.getByText("预览为只读操作，零写入副作用")).not.toBeNull();
    // 理由默认带 rationale_draft
    const rationaleInput = screen.getByTestId("relation-rationale-input");
    expect((rationaleInput as HTMLTextAreaElement).value).toBe("两概念常在同一文档出现。");

    expect(apiClient.acceptRelationSuggestion).not.toHaveBeenCalled();
    await waitFor(() => {
      expect((screen.getByTestId("btn-confirm-relation") as HTMLButtonElement).disabled).toBe(
        false,
      );
    });
    await user.click(screen.getByTestId("btn-confirm-relation"));

    await waitFor(() => {
      expect(apiClient.acceptRelationSuggestion).toHaveBeenCalledWith({
        fingerprint: FP,
        source_id: "c-kafka",
        target_id: "c-flink",
        relation_type: "PAIRS_WITH",
        rationale: "两概念常在同一文档出现。",
      });
    });
    const toastNode = await screen.findByTestId("app-toast");
    expect(toastNode.textContent).toContain("已写入关系图谱");
  });

  it("blocks confirm when preview reports cycle / already exists / forbidden relation type", async () => {
    vi.mocked(apiClient.fetchRelationSuggestions).mockResolvedValue(SUGGESTIONS_RESPONSE);
    vi.mocked(apiClient.fetchRelationPreview).mockResolvedValue({
      ...PREVIEW_OK,
      would_create_cycle: true,
      already_exists: true,
      relation_type_allowed: false,
    });
    const user = userEvent.setup();
    renderDrawer();

    await screen.findByTestId("relation-suggestion-row");
    await user.click(screen.getByTestId(`btn-preview-suggestion-${FP}`));

    expect(await screen.findByTestId("relation-preview-card")).not.toBeNull();
    expect(screen.getByText("层级关系将成环，落盘将被拦截")).not.toBeNull();
    expect(screen.getByText("该关系已存在")).not.toBeNull();
    expect(screen.getByText("该关系类型不可用于建议落盘")).not.toBeNull();
    expect((screen.getByTestId("btn-confirm-relation") as HTMLButtonElement).disabled).toBe(true);
    expect(apiClient.acceptRelationSuggestion).not.toHaveBeenCalled();
  });

  it("ignores a suggestion only after Popconfirm confirmation and refreshes the scan", async () => {
    vi.mocked(apiClient.fetchRelationSuggestions).mockResolvedValue(SUGGESTIONS_RESPONSE);
    vi.mocked(apiClient.rejectRelationSuggestion).mockResolvedValue({
      rejected: true,
      fingerprint: FP,
      entry: {
        kind: "concept",
        fingerprint: FP,
        rejected_at: "2026-12-09T00:00:00Z",
      },
    });
    const user = userEvent.setup();
    renderDrawer();

    await screen.findByTestId("relation-suggestion-row");
    await user.click(screen.getByTestId(`btn-ignore-suggestion-${FP}`));
    expect(apiClient.rejectRelationSuggestion).not.toHaveBeenCalled();
    expect(await screen.findByText("确认永久忽略该建议？")).not.toBeNull();

    await user.click(await screen.findByRole("button", { name: "确认忽略" }));
    await waitFor(() => {
      expect(apiClient.rejectRelationSuggestion).toHaveBeenCalledWith({
        fingerprint: FP,
        source_id: "c-kafka",
        target_id: "c-flink",
        relation_type: "PAIRS_WITH",
      });
    });
    await waitFor(() => {
      expect(apiClient.fetchRelationSuggestions).toHaveBeenCalledTimes(2);
    });
  });
});
