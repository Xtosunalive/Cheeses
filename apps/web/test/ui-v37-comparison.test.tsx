// @vitest-environment happy-dom
import { OriginalComparison } from "@/features/sources/OriginalComparison";
import { apiClient } from "@/lib/api-client";
import type { EvidenceOrganizeStatus, KnowledgePack } from "@cheeses/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupDomShims } from "./helpers/ui-test-utils";

/**
 * v3.7 W5「对照原文」组件回归（UI-R21-01/02/03、UI-R22-01、UI-R24-03/04）：
 * - 零组整块不渲染（零条等同从无）；单成员组只呈原段；多成员组「AI 提示 + 状态 + 原句」；
 * - 组状态三态文案（可查看原句 / 先后不明·说法不同 / 原文已变化）；历史起点提示；
 * - 出处点击先重取复核：失配提示「暂时找不到原句」，命中按行号回源；
 * - 读取失败就近重试（诚实四态）；文档引用区默认收起，展开才请求。
 */

function renderWithQuery(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

/** 认证上下文注入（comparison-empty 仅本人读自动整理配置判别零组原因）。 */
const authState = vi.hoisted(() => ({
  current: null as null | {
    status?: {
      auth_mode?: string;
      authenticated?: boolean;
      account?: { system_role?: string } | null;
    };
  },
}));
vi.mock("@/lib/auth-context", () => ({
  useOptionalAuth: () => authState.current,
}));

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
    getDocumentEvidencePack: vi.fn(),
    getEvidenceOrganizeStatus: vi.fn(),
    runOnceEvidenceOrganize: vi.fn(),
  },
}));

const passage = {
  passage_id: "p-1",
  document_id: "doc-a",
  source_root: "root",
  relative_path: "东馆/巡检.md",
  dir_path: "东馆",
  document_title: "巡检",
  heading_path: [],
  passage_kind: "prose" as const,
  block_id: null,
  start_line: 4,
  end_line: 4,
  char_count: 20,
  passage_hash: "hash-1",
  anchors: { tags: [], codes: [], versions: [], wikilinks: [], project_scope: "东馆" },
  event_date: null,
  ordinal: 0,
  content: "排练厅打印两张票，想再查关闭重发后的结果。",
};

function member(
  evidenceId: string,
  documentId: string,
  relativePath: string,
  line: number,
  excerpt: string,
) {
  return {
    evidence_id: evidenceId,
    document_id: documentId,
    relative_path: relativePath,
    source_sequence: 1,
    start_line: line,
    end_line: line,
    range_hash: `rh-${evidenceId}`,
    event_date: null,
    excerpt,
    project_scope: "东馆",
  };
}

function packOf(
  groups: KnowledgePack["groups"],
  events: KnowledgePack["events"] = [],
  historyStartedAt: string | null = null,
  organizeFailed = false,
): { pack: KnowledgePack; organize_failed: boolean } {
  return {
    pack: {
      library_id: "lib",
      generated_at: "2026-12-23T00:00:00.000Z",
      history_started_at: historyStartedAt,
      groups,
      events,
    },
    organize_failed: organizeFailed,
  };
}

const twoMemberPack = () =>
  packOf([
    {
      group_id: "g1",
      topic: "同一实践过程的候选关联组",
      target_ref: "ev-2",
      rationale: "",
      status: "needs_review",
      status_reason: "模型候选,待人工核对",
      analysis_status: "analyzed",
      analysis_reason: "",
      members: [
        member("ev-1", "doc-a", "东馆/巡检.md", 4, "排练厅打印两张票，想再查关闭重发后的结果。"),
        member("ev-2", "doc-b", "东馆/复验.md", 4, "关闭重发后试了十次，每次一张。"),
      ],
    },
  ]);

/** 自动整理状态夹具（EvidenceOrganizeStatus 脱敏回执形状）。 */
function organizeStatus(overrides: Partial<EvidenceOrganizeStatus>): EvidenceOrganizeStatus {
  return {
    enabled: true,
    valid: true,
    status_reason: "",
    destination: "local_loopback",
    endpoint: "http://127.0.0.1:9/v1",
    model_digest: "digest",
    generation: 1,
    granted_at: "2026-12-23T00:00:00.000Z",
    epoch: 1,
    consent_epoch: 1,
    local_dir_prefixes: ["东馆/"],
    cloud_dir_prefixes: [],
    cloud_doc_ids_count: 0,
    granted_by: "local-owner",
    ...overrides,
  };
}

describe("OriginalComparison（v3.7 W5 真实知识包）", () => {
  beforeEach(() => {
    setupDomShims();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("零组显示「暂无可对照的原文」真空态；全部不可见与从无结果表现一致（返修第 4 项）", async () => {
    vi.mocked(apiClient.getDocumentEvidencePack).mockResolvedValue(packOf([]));
    // 本人已开启且当前目录已允许：零组＝确无匹配，纯真空态。
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockResolvedValue({
      status: organizeStatus({}),
    });
    const { container } = renderWithQuery(
      <OriginalComparison documentId="doc-a" path="东馆/巡检.md" passage={passage} />,
    );
    await waitFor(() => {
      expect(screen.getByTestId("comparison-empty")).toBeDefined();
    });
    // 真空态零元数据外泄：无组、无成员、无编号。
    expect(container.textContent).toContain("暂无可对照的原文");
    expect(container.textContent).not.toContain("AI 提示");
    expect(container.textContent).not.toContain("ev-");
    expect(apiClient.getDocumentEvidencePack).toHaveBeenCalled();
  });

  it("零组原因判别（UI-R9-01/AC-R9-16）：未开启、须重新允许、未配模型、范围未允许分别提示；非本人零配置查询", async () => {
    vi.mocked(apiClient.getDocumentEvidencePack).mockResolvedValue(packOf([]));
    const renderEmpty = () =>
      renderWithQuery(
        <OriginalComparison documentId="doc-a" path="东馆/巡检.md" passage={passage} />,
      );
    // ① 本人未开启自动整理（负责人实测场景：模型已配、未开启）→「自动整理未开启」。
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockResolvedValue({
      status: organizeStatus({ enabled: false, valid: false, status_reason: "未开启自动整理" }),
    });
    const disabled = renderEmpty();
    await waitFor(() => {
      expect(screen.getByTestId("comparison-empty-hint")).toBeDefined();
    });
    expect(disabled.container.textContent).toContain("自动整理未开启");
    expect(disabled.container.textContent).not.toContain("暂无可对照的原文");
    cleanup();
    // ② 许可硬性失配（切库/范围变动）→「自动整理需重新允许」。
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockResolvedValue({
      status: organizeStatus({
        valid: false,
        status_reason: "切换知识库后原许可已失效，须重新允许",
      }),
    });
    const invalid = renderEmpty();
    await waitFor(() => {
      expect(invalid.container.textContent).toContain("自动整理需重新允许");
    });
    cleanup();
    // ③ 模型未配置 →「尚未配置模型」。
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockResolvedValue({
      status: organizeStatus({ valid: false, status_reason: "发现模型未配置" }),
    });
    const noModel = renderEmpty();
    await waitFor(() => {
      expect(noModel.container.textContent).toContain("尚未配置模型");
    });
    cleanup();
    // ④ 已开启但当前目录不在允许范围 →「当前目录未允许自动整理」（含无尾斜杠兄弟目录边界）。
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockResolvedValue({
      status: organizeStatus({ local_dir_prefixes: ["其他库/"] }),
    });
    const outOfScope = renderEmpty();
    await waitFor(() => {
      expect(outOfScope.container.textContent).toContain("当前目录未允许自动整理");
    });
    cleanup();
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockResolvedValue({
      status: organizeStatus({ local_dir_prefixes: ["东馆"] }),
    });
    const siblingDir = renderWithQuery(
      <OriginalComparison documentId="doc-a" path="东馆二期/巡检.md" passage={passage} />,
    );
    await waitFor(() => {
      expect(siblingDir.container.textContent).toContain("当前目录未允许自动整理");
    });
    cleanup();
    // ⑤ 非本人读者：零组纯真空态，绝不查询本人自动整理配置（零配置外泄）。
    authState.current = {
      status: {
        auth_mode: "required",
        authenticated: true,
        account: { system_role: "contributor" },
      },
    };
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockClear();
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockResolvedValue({
      status: organizeStatus({ enabled: false }),
    });
    const restricted = renderEmpty();
    await waitFor(() => {
      expect(restricted.container.textContent).toContain("暂无可对照的原文");
    });
    expect(apiClient.getEvidenceOrganizeStatus).not.toHaveBeenCalled();
    expect(restricted.container.textContent).not.toContain("自动整理");
    authState.current = null;
  });

  it("多成员组：AI 提示 + 待核对状态 + 原句；单成员组只呈原段", async () => {
    vi.mocked(apiClient.getDocumentEvidencePack).mockResolvedValue(twoMemberPack());
    const { container } = renderWithQuery(
      <OriginalComparison documentId="doc-a" path="东馆/巡检.md" passage={passage} />,
    );
    await waitFor(() => {
      expect(container.textContent).toContain("AI 提示");
    });
    // 默认待核对（无时间矛盾事件）→「先后不明，查看原句」。
    expect(screen.getByText("先后不明，查看原句")).toBeDefined();
    // 折叠展开后可见原句与所选原段标记。
    await userEvent.click(screen.getByText("先后不明，查看原句"));
    await waitFor(() => {
      expect(container.textContent).toContain("关闭重发后试了十次，每次一张");
    });
    expect(container.textContent).toContain("所选原段");
    expect(container.textContent).toContain("复验 L4");
    expect(container.textContent).toContain("日期未知");

    // 单成员组：只呈原段（本组唯一成员即所选原段），无 AI 提示无折叠。
    vi.mocked(apiClient.getDocumentEvidencePack).mockResolvedValue(
      packOf([
        {
          group_id: "g2",
          topic: "同一实践过程的候选关联组",
          target_ref: "ev-1",
          rationale: "",
          status: "needs_review",
          status_reason: "",
          analysis_status: "analyzed",
          analysis_reason: "",
          members: [member("ev-1", "doc-a", "东馆/巡检.md", 4, "排练厅打印两张票。")],
        },
      ]),
    );
    const single = renderWithQuery(
      <OriginalComparison documentId="doc-a" path="东馆/巡检.md" passage={passage} />,
    );
    await waitFor(() => {
      expect(single.container.textContent).toContain("所选原段");
    });
    expect(single.container.textContent).not.toContain("AI 提示");
    // 非所选成员的单成员组：直接呈原句。
    vi.mocked(apiClient.getDocumentEvidencePack).mockResolvedValue(
      packOf([
        {
          group_id: "g3",
          topic: "同一实践过程的候选关联组",
          target_ref: "ev-9",
          rationale: "",
          status: "needs_review",
          status_reason: "",
          analysis_status: "analyzed",
          analysis_reason: "",
          members: [member("ev-9", "doc-b", "东馆/复验.md", 4, "关闭重发后试了十次，每次一张。")],
        },
      ]),
    );
    const quoteOnly = renderWithQuery(
      <OriginalComparison documentId="doc-a" path="东馆/巡检.md" passage={passage} />,
    );
    await waitFor(() => {
      expect(quoteOnly.container.textContent).toContain("关闭重发后试了十次，每次一张");
    });
    expect(quoteOnly.container.textContent).not.toContain("AI 提示");
  });

  it("出处点击先重取复核：失配提示暂时找不到原句；命中按行号回源", async () => {
    vi.mocked(apiClient.getDocumentEvidencePack).mockResolvedValueOnce(twoMemberPack());
    const onOpenDocument = vi.fn();
    const { container } = renderWithQuery(
      <OriginalComparison
        documentId="doc-a"
        path="东馆/巡检.md"
        passage={passage}
        onOpenDocument={onOpenDocument}
      />,
    );
    await waitFor(() => {
      expect(container.textContent).toContain("AI 提示");
    });
    await userEvent.click(screen.getByText("先后不明，查看原句"));
    const locateButton = await screen.findByTestId("comparison-locate-ev-2");
    // 重取返回空包（成员已失效）→ 收回旧摘录与跳转，原处提示。
    vi.mocked(apiClient.getDocumentEvidencePack).mockResolvedValueOnce(packOf([]));
    await userEvent.click(locateButton);
    await waitFor(() => {
      expect(screen.getByTestId("comparison-lost")).toBeDefined();
    });
    expect(onOpenDocument).not.toHaveBeenCalled();

    // 命中场景：重取仍含成员 → 回源到目标文档与行号。
    vi.mocked(apiClient.getDocumentEvidencePack).mockResolvedValue(twoMemberPack());
    const hit = renderWithQuery(
      <OriginalComparison
        documentId="doc-a"
        path="东馆/巡检.md"
        passage={passage}
        onOpenDocument={onOpenDocument}
      />,
    );
    await waitFor(() => {
      expect(hit.container.textContent).toContain("AI 提示");
    });
    await userEvent.click(screen.getByText("先后不明，查看原句"));
    const hitButton = await screen.findByTestId("comparison-locate-ev-2");
    await userEvent.click(hitButton);
    await waitFor(() => {
      expect(onOpenDocument).toHaveBeenCalledWith("doc-b", 4);
    });
  });

  it("切段后迟到的回源复核不得触发旧导航（UI-R21-03 选段生命周期：过滤迟到响应）", async () => {
    const onOpenDocument = vi.fn();
    const passageLate = {
      ...passage,
      passage_id: "p-9",
      start_line: 12,
      end_line: 12,
      content: "另起一段，等待新的对照内容。",
    };
    // ① 首载立即返回；② 点击回源的重取与 ③ 新选段的包请求都扣住不放。
    let calls = 0;
    const deferred: Array<(value: { pack: KnowledgePack; organize_failed: boolean }) => void> = [];
    vi.mocked(apiClient.getDocumentEvidencePack).mockImplementation(async () => {
      calls += 1;
      if (calls === 1) return twoMemberPack();
      return new Promise((resolve) => {
        deferred.push(resolve);
      });
    });
    const viewClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={viewClient}>
        <OriginalComparison
          documentId="doc-a"
          path="东馆/巡检.md"
          passage={passage}
          onOpenDocument={onOpenDocument}
        />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(view.container.textContent).toContain("AI 提示");
    });
    await userEvent.click(screen.getByText("先后不明，查看原句"));
    const locateButton = await screen.findByTestId("comparison-locate-ev-2");
    await userEvent.click(locateButton);
    await waitFor(() => {
      expect(deferred.length).toBe(1);
    });
    // 切到另一原段（同文档不同段）：选段生命周期变化，旧复核请求尚未返回（同一查询客户端）。
    view.rerender(
      <QueryClientProvider client={viewClient}>
        <OriginalComparison
          documentId="doc-a"
          path="东馆/巡检.md"
          passage={passageLate}
          onOpenDocument={onOpenDocument}
        />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(deferred.length).toBe(2);
    });
    // 新选段的包先返回（真实 200），随后放回旧复核响应（同样是完成的真实 200）。
    deferred[1]?.(twoMemberPack());
    await waitFor(() => {
      expect(view.container.textContent).toContain("AI 提示");
    });
    deferred[0]?.(twoMemberPack());
    await waitFor(() => {
      expect(calls).toBe(3);
    });
    // 旧请求返回不得触发跳转、不得改变新内容、不得误报「找不到原句」。
    expect(onOpenDocument).not.toHaveBeenCalled();
    expect(screen.queryByTestId("comparison-lost")).toBeNull();
  });

  it("读取失败就近重试；恢复起点提示历史无法重建", async () => {
    const { ApiClientError } = (await import("@/lib/api-client")) as {
      ApiClientError: new (status: number, code: string, message: string) => Error;
    };
    const failure = {
      new() {
        return new ApiClientError(500, "INTERNAL_ERROR", "boom");
      },
    }.new();
    vi.mocked(apiClient.getDocumentEvidencePack).mockRejectedValue(failure);
    const { container } = renderWithQuery(
      <OriginalComparison documentId="doc-a" path="东馆/巡检.md" passage={passage} />,
    );
    await waitFor(() => {
      expect(screen.getByTestId("comparison-error")).toBeDefined();
    });
    expect(container.textContent).toContain("读取原文失败");
    // 重试后成功。
    vi.mocked(apiClient.getDocumentEvidencePack).mockResolvedValue(
      packOf(twoMemberPack().pack.groups, [], "2026-01-01T00:00:00.000Z"),
    );
    await userEvent.click(screen.getByTestId("comparison-retry"));
    await waitFor(() => {
      expect(container.textContent).toContain("历史记录无法从原文重建");
    });
  });

  it("文档引用区默认收起（展开才请求）；零组不渲染展开内容", async () => {
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockResolvedValue({
      status: organizeStatus({}),
    });
    const { container } = renderWithQuery(
      <OriginalComparison documentId="doc-a" path="东馆/巡检.md" />,
    );
    // 未展开零请求。
    expect(apiClient.getDocumentEvidencePack).not.toHaveBeenCalled();
    expect(container.textContent).toContain("对照原文");
    // 展开请求零组 → 无组内容。
    vi.mocked(apiClient.getDocumentEvidencePack).mockResolvedValue(packOf([]));
    await userEvent.click(screen.getByText("对照原文"));
    await waitFor(() => {
      expect(apiClient.getDocumentEvidencePack).toHaveBeenCalled();
    });
    expect(container.textContent).not.toContain("AI 提示");
  });

  it("零组整理失败（UI-R9-01）：本人提示「整理失败」并就近单次重试；非本人纯真空态", async () => {
    vi.mocked(apiClient.getDocumentEvidencePack).mockResolvedValue(packOf([], [], null, true));
    vi.mocked(apiClient.getEvidenceOrganizeStatus).mockResolvedValue({
      status: organizeStatus({}),
    });
    vi.mocked(apiClient.runOnceEvidenceOrganize).mockResolvedValue({
      queued: 1,
      deduplicated: 0,
      reason: "",
    });
    const { container } = renderWithQuery(
      <OriginalComparison documentId="doc-a" path="东馆/巡检.md" passage={passage} />,
    );
    await waitFor(() => {
      expect(screen.getByTestId("comparison-organize-failed")).toBeDefined();
    });
    expect(container.textContent).toContain("整理失败");
    await userEvent.click(screen.getByTestId("comparison-organize-retry"));
    await waitFor(() => {
      expect(apiClient.runOnceEvidenceOrganize).toHaveBeenCalledWith({
        destination: "local_loopback",
        local_dir_prefixes: ["东馆/"],
      });
    });
    cleanup();
    // 非本人读者即使数据带标记也只呈现纯真空态，零整理失败提示。
    authState.current = {
      status: {
        auth_mode: "required",
        authenticated: true,
        account: { system_role: "contributor" },
      },
    };
    const restricted = renderWithQuery(
      <OriginalComparison documentId="doc-a" path="东馆/巡检.md" passage={passage} />,
    );
    await waitFor(() => {
      expect(restricted.container.textContent).toContain("暂无可对照的原文");
    });
    expect(restricted.container.textContent).not.toContain("整理失败");
    authState.current = null;
  });

  it("组状态文案（UI-R24-03）：valid 显「可查看原句」，stale 显「原文已变化，查看原句」", async () => {
    const validBase = twoMemberPack();
    validBase.pack.groups[0]!.status = "valid";
    vi.mocked(apiClient.getDocumentEvidencePack).mockResolvedValue(validBase);
    renderWithQuery(
      <OriginalComparison documentId="doc-a" path="东馆/巡检.md" passage={passage} />,
    );
    await waitFor(() => {
      expect(screen.getByText("可查看原句")).toBeDefined();
    });
    cleanup();
    const staleBase = twoMemberPack();
    staleBase.pack.groups[0]!.status = "stale";
    vi.mocked(apiClient.getDocumentEvidencePack).mockResolvedValue(staleBase);
    renderWithQuery(
      <OriginalComparison documentId="doc-a" path="东馆/巡检.md" passage={passage} />,
    );
    await waitFor(() => {
      expect(screen.getByText("原文已变化，查看原句")).toBeDefined();
    });
  });
});
