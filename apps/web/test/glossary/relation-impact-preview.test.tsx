// @vitest-environment happy-dom
import { DedupeCandidatesDrawer } from "@/features/glossary/DedupeCandidatesDrawer";
import { RelationSuggestionsDrawer } from "@/features/glossary/RelationSuggestionsDrawer";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type {
  DedupeCandidate,
  DedupeRef,
  RelationImpactPreviewResponse,
  RelationSuggestion,
  RelationSuggestionsResponse,
} from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createInteractiveQueryClient,
  flushModalMotion,
  setupDomShims,
} from "../helpers/ui-test-utils";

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
    previewRelationImpact: vi.fn(),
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

const SUGGESTION: RelationSuggestion = {
  fingerprint: "rel-kafka-flink",
  source: {
    concept_id: "c-kafka",
    name: "Kafka",
    domain_ids: ["d-1"],
    domain_names: ["消息队列"],
  },
  target: {
    concept_id: "c-flink",
    name: "Flink",
    domain_ids: ["d-2"],
    domain_names: ["流计算"],
  },
  recommended_relation_type: "PAIRS_WITH",
  allowed_relation_types: ["PAIRS_WITH"],
  cooccurrence: { score: 0.8, shared_doc_count: 1, shared_docs: [] },
  topology: { score: 0.5, common_neighbor_count: 0, common_neighbor_names: [], adamic_adar: 0 },
  combined_score: 0.7,
  rationale_draft: "两概念常在同一文档出现。",
  cross_author: false,
  cross_domain: false,
  requires_steward_approval: false,
};

const SUGGESTIONS_RESPONSE: RelationSuggestionsResponse = {
  items: [SUGGESTION],
  total: 1,
  allowed_relation_types: [{ key: "PAIRS_WITH", display_name: "配合使用", acyclic: false }],
  scanned_at: "2026-12-09T00:00:00Z",
};

const MERGE_CANDIDATE: DedupeCandidate = {
  fingerprint: "fp-kafka-flink",
  left_ref: buildRef({ ref_kind: "concept", ref_id: "c-kafka", name: "Kafka" }),
  // 终验裁决 #64 硬伤 1：影响预览仅双端已确认概念可用，夹具改为双 concept 正例。
  right_ref: buildRef({ ref_kind: "concept", ref_id: "c-flink", name: "Flink" }),
  match_reason: "exact_norm",
  score: 0.92,
  ambiguous: false,
  ambiguity_reasons: [],
  cross_author: false,
  cross_domain: false,
  recommended_action: "merge_certified_alias",
  requires_steward_approval: false,
};

const PENDING_CANDIDATE: DedupeCandidate = {
  ...MERGE_CANDIDATE,
  fingerprint: "fp-kafka-pending",
  right_ref: buildRef({ ref_kind: "pending", ref_id: "pk-flink", name: "Flink" }),
  recommended_action: "attach_pending_to_concept",
};

const DEDUPE_RESPONSE_WITH_PENDING = {
  items: [MERGE_CANDIDATE, PENDING_CANDIDATE],
  total: 2,
  ambiguous_count: 0,
  scanned_at: "2026-12-09T00:00:00Z",
};

const DEDUPE_RESPONSE = {
  items: [MERGE_CANDIDATE],
  total: 1,
  ambiguous_count: 0,
  scanned_at: "2026-12-09T00:00:00Z",
};

const IMPACT_OK: RelationImpactPreviewResponse = {
  affected_nodes: [
    { concept_id: "c-mq", name: "消息队列", hop: 1 },
    { concept_id: "c-stream", name: "流处理", hop: 2 },
  ],
  repointed_relations: [
    {
      source_id: "c-kafka",
      source_name: "Kafka",
      target_id: "c-mq",
      target_name: "消息队列",
      relation_type: "PAIRS_WITH",
    },
  ],
  hop_distribution: [
    { hop: 1, count: 1 },
    { hop: 2, count: 1 },
  ],
  truncated: false,
  scanned_at: "2026-12-09T00:00:00Z",
};

function renderNode(node: Parameters<typeof render>[0]) {
  return render(
    <QueryClientProvider client={createInteractiveQueryClient()}>
      <AntApp>
        <ToastApiBinding />
        {node}
      </AntApp>
    </QueryClientProvider>,
  );
}

describe("M25 RelationImpactPreviewModal", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
    vi.mocked(apiClient.fetchRelationSuggestions).mockResolvedValue(SUGGESTIONS_RESPONSE);
    vi.mocked(apiClient.scanDedupeCandidates).mockResolvedValue(DEDUPE_RESPONSE);
    vi.mocked(apiClient.previewRelationImpact).mockResolvedValue(IMPACT_OK);
  });

  afterEach(() => {
    cleanup();
  });

  it("opens from the suggestion frontier, fetches read-only BFS grouped by hop, and switches 2/3 hops", async () => {
    const user = userEvent.setup();
    renderNode(<RelationSuggestionsDrawer open onClose={vi.fn()} />);

    await screen.findByTestId("relation-suggestion-row");
    expect(apiClient.previewRelationImpact).not.toHaveBeenCalled();

    await user.click(screen.getByTestId(`btn-impact-preview-${SUGGESTION.fingerprint}`));

    await waitFor(() => {
      expect(apiClient.previewRelationImpact).toHaveBeenCalledWith({
        source_id: "c-kafka",
        target_id: "c-flink",
        relation_type: "PAIRS_WITH",
        max_hops: 2,
      });
    });
    expect(await screen.findByTestId("relation-impact-preview-modal")).not.toBeNull();
    // Timeline 轴（返工轮 2）：按跳数分组的受影响节点 + 组级裸数字 + 关系区块
    const modal = screen.getByTestId("relation-impact-preview-modal");
    expect(within(modal).getByText(/受影响概念 2/)).not.toBeNull();
    expect(within(modal).getByTestId("impact-hop-group-1").textContent).toContain("消息队列");
    expect(within(modal).getByTestId("impact-hop-group-2").textContent).toContain("流处理");
    expect(within(modal).getByText("第 1 跳")).not.toBeNull();
    // v3.2 #67：建图建议前沿（拟定新边）不显示面向合并的「将被重指的关系」，
    // 改述为「周边既有关系（供参考）」；摘要行同步用「周边既有关系」口径
    expect(within(modal).getByText("周边既有关系（供参考）")).not.toBeNull();
    expect(within(modal).getByText(/周边既有关系 1/)).not.toBeNull();
    expect(modal.textContent).not.toContain("将被重指");
    expect(within(modal).getByText("配合使用")).not.toBeNull();

    await user.click(screen.getByTestId("impact-preview-hops-switch"));
    await user.click(await screen.findByText("3 跳"));
    await waitFor(() => {
      expect(apiClient.previewRelationImpact).toHaveBeenCalledWith(
        expect.objectContaining({ max_hops: 3 }),
      );
    });

    // 预览是纯读：全程零写调用
    expect(apiClient.acceptRelationSuggestion).not.toHaveBeenCalled();
    expect(apiClient.rejectRelationSuggestion).not.toHaveBeenCalled();
  });

  it("cancels with zero residue: closing and reopening refetches and no write call ever fires", async () => {
    const user = userEvent.setup();
    renderNode(<RelationSuggestionsDrawer open onClose={vi.fn()} />);

    await screen.findByTestId("relation-suggestion-row");
    await user.click(screen.getByTestId(`btn-impact-preview-${SUGGESTION.fingerprint}`));
    await screen.findByTestId("relation-impact-preview-modal");
    await waitFor(() => {
      expect(apiClient.previewRelationImpact).toHaveBeenCalledTimes(1);
    });

    // 关闭（取消）→ 重开：重新拉取（每次打开全新挂载），不残留任何写调用
    await user.click(screen.getByTestId("btn-cancel-impact-preview"));
    await waitFor(() => {
      // happy-dom 不触发真实 transition 事件，逐轮补发合成事件完成 Modal leave 动画
      flushModalMotion();
      expect(screen.queryByTestId("relation-impact-preview-modal")).toBeNull();
    });
    await user.click(screen.getByTestId(`btn-impact-preview-${SUGGESTION.fingerprint}`));
    await waitFor(() => {
      expect(apiClient.previewRelationImpact).toHaveBeenCalledTimes(2);
    });
    expect(apiClient.acceptRelationSuggestion).not.toHaveBeenCalled();
    expect(apiClient.rejectRelationSuggestion).not.toHaveBeenCalled();
  });

  it("shows truncated notice and honest error / empty states inside the modal", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.previewRelationImpact).mockResolvedValue({
      ...IMPACT_OK,
      truncated: true,
      affected_nodes: [],
      repointed_relations: [],
      hop_distribution: [],
    });
    renderNode(<RelationSuggestionsDrawer open onClose={vi.fn()} />);

    await screen.findByTestId("relation-suggestion-row");
    await user.click(screen.getByTestId(`btn-impact-preview-${SUGGESTION.fingerprint}`));

    expect(await screen.findByText("已超出跳数上限，仅展示前 2 跳")).not.toBeNull();
    expect(screen.getByTestId("impact-preview-empty")).not.toBeNull();

    // 失败态：就近重试，绝不伪装空态
    vi.mocked(apiClient.previewRelationImpact).mockRejectedValue(
      new (ApiClientError as new (s: number, c: string, m: string) => ApiClientError)(
        500,
        "INTERNAL_ERROR",
        "预览失败",
      ),
    );
    await user.click(screen.getByTestId("btn-cancel-impact-preview"));
    await waitFor(() => {
      flushModalMotion();
      expect(screen.queryByTestId("relation-impact-preview-modal")).toBeNull();
    });
    await user.click(screen.getByTestId(`btn-impact-preview-${SUGGESTION.fingerprint}`));
    expect(await screen.findByTestId("impact-preview-error")).not.toBeNull();
  });

  it("opens from the dedupe merge frontier with RELATED_TO placeholder and zero write calls", async () => {
    const user = userEvent.setup();
    renderNode(<DedupeCandidatesDrawer open onClose={vi.fn()} />);

    await screen.findByTestId("dedupe-candidate-row");
    await user.click(screen.getByTestId(`btn-impact-preview-${MERGE_CANDIDATE.fingerprint}`));

    // 合并前沿无拟定类型：relation_type 传 RELATED_TO 占位（服务端 BFS 与重指清单零排除，均不消费该字段）
    await waitFor(() => {
      expect(apiClient.previewRelationImpact).toHaveBeenCalledWith({
        source_id: "c-kafka",
        target_id: "c-flink",
        relation_type: "RELATED_TO",
        max_hops: 2,
      });
    });
    expect(await screen.findByTestId("relation-impact-preview-modal")).not.toBeNull();
    // v3.2 #67：去重合并前沿 → 关系区块保持合并语义「将被重指的关系」，
    // 不出现建图建议前沿的「周边既有关系」改述
    const modal = screen.getByTestId("relation-impact-preview-modal");
    expect(within(modal).getByText("将被重指的关系")).not.toBeNull();
    expect(within(modal).getByText(/重指关系 1/)).not.toBeNull();
    expect(modal.textContent).not.toContain("周边既有关系");
    expect(apiClient.acceptDedupeCandidate).not.toHaveBeenCalled();
    expect(apiClient.batchAcceptDedupeCandidates).not.toHaveBeenCalled();

    // 关闭零残留：重开重新请求
    await user.click(screen.getByTestId("btn-cancel-impact-preview"));
    await waitFor(() => {
      flushModalMotion();
      expect(screen.queryByTestId("relation-impact-preview-modal")).toBeNull();
    });
    await user.click(screen.getByTestId(`btn-impact-preview-${MERGE_CANDIDATE.fingerprint}`));
    await waitFor(() => {
      expect(apiClient.previewRelationImpact).toHaveBeenCalledTimes(2);
    });
  });

  it("hides the impact preview entry for candidates involving a pending ref (server would 404)", async () => {
    vi.mocked(apiClient.scanDedupeCandidates).mockResolvedValue(DEDUPE_RESPONSE_WITH_PENDING);
    renderNode(<DedupeCandidatesDrawer open onClose={vi.fn()} />);

    // 双端已确认候选有入口；含 pending 一端的候选绝不渲染影响预览（终验裁决 #64 硬伤 1）。
    // 先等两行候选都渲染完成，再断言入口有无（防假通过）。
    await screen.findByTestId(`btn-merge-candidate-${MERGE_CANDIDATE.fingerprint}`);
    await screen.findByTestId(`btn-merge-candidate-${PENDING_CANDIDATE.fingerprint}`);
    expect(screen.getByTestId(`btn-impact-preview-${MERGE_CANDIDATE.fingerprint}`)).not.toBeNull();
    expect(screen.queryByTestId(`btn-impact-preview-${PENDING_CANDIDATE.fingerprint}`)).toBeNull();
    expect(apiClient.previewRelationImpact).not.toHaveBeenCalled();
  });

  it("renders the window cooccurrence evidence block with L{n} drill-down and privacy fallback", async () => {
    vi.mocked(apiClient.fetchRelationSuggestions).mockResolvedValue({
      ...SUGGESTIONS_RESPONSE,
      items: [
        {
          ...SUGGESTION,
          window_cooccurrence: {
            score: 0.6,
            shared_window_count: 2,
            hits: [
              {
                document_id: "doc-1",
                relative_path: "notes/kafka.md",
                title: "Kafka 笔记",
                line: 42,
                locator: "L42",
                excerpt: "Kafka 与 Flink 常在同一段落出现",
              },
              {
                document_id: "doc-2",
                relative_path: "",
                title: "受保护笔记",
                line: 7,
                locator: "L7",
                excerpt: "私有摘录内容",
              },
            ],
          },
        },
      ],
    });

    renderNode(<RelationSuggestionsDrawer open onClose={vi.fn()} />);
    const block = await screen.findByTestId(`window-cooccurrence-${SUGGESTION.fingerprint}`);
    expect(block.textContent).toContain("段落相邻");
    expect(block.textContent).toContain("共同段落 2");
    expect(block.textContent).toContain("Kafka 笔记（L42）");
    expect(block.textContent).toContain("Kafka 与 Flink 常在同一段落出现");
    // 他人私有文档只显示标题，不出路径与行号
    expect(block.textContent).toContain("受保护笔记");
    expect(block.textContent).not.toContain("notes/");
  });
});
