// @vitest-environment happy-dom
import { McpPassageExposureCard } from "@/features/settings/McpPassageExposureCard";
import { McpPreviewQueryCard } from "@/features/settings/McpPreviewQueryCard";
import type { McpReturnSnapshot } from "@/features/settings/mcp-return-state-pure";
import { apiClient, bumpLibraryGeneration } from "@/lib/api-client";
import { v38ApiClient } from "@/lib/api-client-v38";
import { queryKeys } from "@/lib/query-keys";
import { ToastApiBinding } from "@/lib/toast";
import { hasDirtySessions } from "@/lib/unsaved-guard";
import type {
  DocumentsTreeResponse,
  GetAccessPolicyResponse,
  GetSettingsResponse,
  McpPreviewQueryResponse,
} from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInteractiveQueryClient, setupDomShims } from "./helpers/ui-test-utils";

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return {
    ...actual,
    apiClient: {
      ...actual.apiClient,
      getAccessPolicy: vi.fn(),
      updateAccessPolicy: vi.fn(),
      getDocumentsTree: vi.fn(),
      getSettings: vi.fn(),
    },
  };
});

vi.mock("@/lib/api-client-v38", () => ({
  v38ApiClient: {
    previewMcpQuery: vi.fn(),
  },
}));

const TREE_RESPONSE: DocumentsTreeResponse = {
  tree: [
    {
      name: "摄影笔记",
      path: "摄影笔记",
      kind: "dir",
      children: [
        {
          name: "人像",
          path: "摄影笔记/人像",
          kind: "dir",
          children: [
            {
              name: "白平衡.md",
              path: "摄影笔记/人像/白平衡.md",
              kind: "file",
              document_id: "doc-1",
              status: "synced",
            },
          ],
        },
      ],
    },
    {
      name: "运维排障",
      path: "运维排障",
      kind: "dir",
      children: [],
    },
    {
      name: "个人隐私与财务",
      path: "个人隐私与财务",
      kind: "dir",
      children: [
        {
          name: "报销明细",
          path: "个人隐私与财务/报销明细",
          kind: "dir",
          children: [],
        },
      ],
    },
  ],
  items: [],
  total: 0,
  drifted_count: 0,
};

const SETTINGS_RESPONSE: GetSettingsResponse = {
  ontology_version: 2,
  ignore_paths: [{ source_root: "default", path_prefix: "个人隐私与财务" }],
  watcher_enabled: true,
};

function makeAccessPolicy(
  enabled = false,
  allowedDirPrefixes: string[] = [],
): GetAccessPolicyResponse {
  return {
    access_policy: {
      mcp_exposure: { allowed_domain_ids: [] },
      passage_exposure: { enabled, allowed_dir_prefixes: [...allowedDirPrefixes] },
    },
    migrated_from_legacy: false,
    ontology_version: 2,
  };
}

function makePreviewResponse(
  overrides?: Partial<McpPreviewQueryResponse>,
): McpPreviewQueryResponse {
  return {
    enabled: true,
    allowed_dir_prefixes: ["运维排障", "摄影笔记"],
    items: [
      {
        passage_id: "p-1",
        document_id: "doc-1",
        relative_path: "运维排障/排练厅复查记录.md",
        document_title: "排练厅复查记录",
        heading_path: ["早班排查"],
        start_line: 14,
        end_line: 18,
        detail_level: "l1",
        excerpt: "早晚班均复现 P18 重复出票；已排除卡纸假设，定位为打印队列重发。",
        truncated: false,
        content_trust: "untrusted_source_excerpt",
        source_type: "user_note",
        l0: "P18 重复出票根因为任务重发，关闭重发后复验通过。",
        l1_facts: ["早晚班均复现 P18 重复出票", "关闭自动重发后连续试打十次通过"],
        summary_status: "ready",
      },
      {
        passage_id: "p-2",
        document_id: "doc-2",
        relative_path: "摄影笔记/人像夜景白平衡校准笔记.md",
        document_title: "人像夜景白平衡校准笔记",
        heading_path: [],
        start_line: 22,
        end_line: 26,
        detail_level: "l1",
        excerpt: "暖色路灯下人物肤色容易偏黄发闷，手动色温压到 3800K 并微调洋红偏移 +2……",
        truncated: true,
        content_trust: "untrusted_source_excerpt",
        source_type: "user_note",
        l0: "暖光夜景手动 3800K 加洋红 +2 可消除人物肤色偏黄。",
        l1_facts: ["手动色温 3800K", "洋红偏移 +2"],
        summary_status: "ready",
      },
    ],
    total: 5,
    truncated: true,
    detail_level: "l1",
    content_trust: "untrusted_source_excerpt",
    source_type: "user_note",
    correlation_id: "corr-1",
    ...overrides,
  };
}

function renderWithHarness(ui: React.ReactNode) {
  const queryClient = createInteractiveQueryClient();
  return {
    queryClient,
    ...render(
      <AntApp>
        <ToastApiBinding />
        <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>
      </AntApp>,
    ),
  };
}

describe("SPEC settings → MCP passage exposure & preview query (v3.8 W5 / UI-R10-01 / UI-R10-03)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getAccessPolicy).mockReset();
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue(makeAccessPolicy(false, []));
    vi.mocked(apiClient.updateAccessPolicy).mockReset();
    vi.mocked(apiClient.updateAccessPolicy).mockImplementation(async (payload) => ({
      access_policy: {
        mcp_exposure: { allowed_domain_ids: [] },
        passage_exposure: {
          enabled: payload.passage_exposure?.enabled ?? false,
          allowed_dir_prefixes: payload.passage_exposure?.allowed_dir_prefixes ?? [],
        },
      },
      ontology_version: 3,
    }));
    vi.mocked(apiClient.getDocumentsTree).mockReset();
    vi.mocked(apiClient.getDocumentsTree).mockResolvedValue(TREE_RESPONSE);
    vi.mocked(apiClient.getSettings).mockReset();
    vi.mocked(apiClient.getSettings).mockResolvedValue(SETTINGS_RESPONSE);
    vi.mocked(v38ApiClient.previewMcpQuery).mockReset();
    vi.mocked(v38ApiClient.previewMcpQuery).mockResolvedValue(makePreviewResponse());
  });

  afterEach(() => {
    cleanup();
  });

  it("UI-R10-01: defaults to off, disables excluded dirs & subdirs with explicit hint, tracks dirty state and saves policy + invalidates caches", async () => {
    const user = userEvent.setup();
    const { queryClient } = renderWithHarness(<McpPassageExposureCard />);
    queryClient.setQueryData(queryKeys.passageSummary("p-1", "l1"), { status: "ready" });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const removeSpy = vi.spyOn(queryClient, "removeQueries");

    const card = await screen.findByTestId("mcp-passage-exposure-card");
    await screen.findByTestId("mcp-passage-exposure-tree-wrap");

    // 默认关、保存按钮仅在有未保存改动时可点击
    const switchEl = within(card).getByTestId("mcp-passage-exposure-switch");
    expect(switchEl.getAttribute("aria-checked")).toBe("false");
    const saveBtn = within(card).getByTestId("btn-save-mcp-passage-exposure") as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    expect(hasDirtySessions()).toBe(false);

    // 排除目录及其子目录灰置不可选，且旁显次要提示
    const excludedNode = within(card).getByTestId("mcp-exposure-dir-个人隐私与财务");
    expect(excludedNode.getAttribute("data-excluded")).toBe("true");
    expect(excludedNode.textContent).toContain("已排除，对外隐藏原段、存档摘录与摘要");
    const excludedTreeNode = excludedNode.closest(".ant-tree-treenode");
    expect(excludedTreeNode?.className).toContain("ant-tree-treenode-disabled");
    const excludedCheckbox = excludedTreeNode?.querySelector(".ant-tree-checkbox");
    expect(excludedCheckbox?.className).toContain("ant-tree-checkbox-disabled");

    const excludedSubNode = within(card).getByTestId("mcp-exposure-dir-个人隐私与财务/报销明细");
    expect(excludedSubNode.getAttribute("data-excluded")).toBe("true");
    expect(excludedSubNode.textContent).toContain("已排除，对外隐藏原段、存档摘录与摘要");
    expect(excludedSubNode.closest(".ant-tree-treenode")?.className).toContain(
      "ant-tree-treenode-disabled",
    );

    // 普通目录可选：打开开关并勾选「运维排障」
    await user.click(switchEl);
    expect(switchEl.getAttribute("aria-checked")).toBe("true");
    expect(saveBtn.disabled).toBe(false);
    expect(hasDirtySessions()).toBe(true);

    const opsCheckbox = within(card)
      .getByTestId("mcp-exposure-dir-运维排障")
      .closest(".ant-tree-treenode")!
      .querySelector(".ant-tree-checkbox")!;
    await user.click(opsCheckbox);

    await user.click(saveBtn);
    await waitFor(() => expect(apiClient.updateAccessPolicy).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.updateAccessPolicy).mock.calls[0]?.[0]).toEqual({
      passage_exposure: {
        enabled: true,
        allowed_dir_prefixes: ["运维排障"],
      },
    });

    await waitFor(() => expect(hasDirtySessions()).toBe(false));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.accessPolicy });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.mcpConnectionInfo });
    expect(removeSpy).toHaveBeenCalledWith({ queryKey: queryKeys.passageSummaryRoot });
  });

  it("UI-R10-01: renders honest loading, error-retry, and empty states", async () => {
    const ApiClientErrorCtor = (await import("@/lib/api-client")).ApiClientError;
    vi.mocked(apiClient.getDocumentsTree)
      .mockRejectedValueOnce(new ApiClientErrorCtor(500, "INTERNAL_ERROR", "目录树加载失败"))
      .mockResolvedValueOnce({ tree: [], items: [], total: 0, drifted_count: 0 });

    const user = userEvent.setup();
    renderWithHarness(<McpPassageExposureCard />);

    const errorBox = await screen.findByTestId("mcp-passage-exposure-error");
    expect(errorBox.textContent).toContain("目录树加载失败");
    await user.click(screen.getByTestId("mcp-passage-exposure-error-retry"));

    const emptyBox = await screen.findByTestId("mcp-passage-exposure-empty");
    expect(emptyBox.textContent).toContain("暂无可选目录");
  });

  it("UI-R10-03: switches L0/L1/L2 levels, renders truncation tags and degraded alert", async () => {
    const user = userEvent.setup();
    vi.mocked(v38ApiClient.previewMcpQuery)
      .mockResolvedValueOnce(
        makePreviewResponse({
          detail_level: "l1",
          degraded_reason: "embedding_endpoint_unreachable",
        }),
      )
      .mockResolvedValueOnce(
        makePreviewResponse({
          detail_level: "l0",
          items: [
            {
              ...makePreviewResponse().items[0]!,
              detail_level: "l0",
              l1_facts: undefined,
            },
          ],
          truncated: false,
        }),
      )
      .mockResolvedValueOnce(
        makePreviewResponse({
          detail_level: "l2",
          items: [
            {
              ...makePreviewResponse().items[0]!,
              detail_level: "l2",
              excerpt: "L14 编号 P18 打印队列在早晚班均出现重复投递。",
              truncated: false,
            },
          ],
          truncated: false,
        }),
      );

    renderWithHarness(<McpPreviewQueryCard />);

    const card = screen.getByTestId("mcp-preview-query-card");
    await user.click(within(within(card).getByTestId("mcp-test-mode-switch")).getByText("片段"));
    const input = within(card).getByTestId("mcp-preview-query-input");
    await user.type(input, "排练厅重复出票");
    await user.click(within(card).getByTestId("btn-mcp-preview-search"));

    await waitFor(() =>
      expect(v38ApiClient.previewMcpQuery).toHaveBeenCalledWith(
        { query: "排练厅重复出票", detail_level: "l1", limit: 10, offset: 0 },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );

    // 向量降级提示
    const degradedAlert = await within(card).findByTestId("mcp-preview-degraded-alert");
    expect(degradedAlert.textContent).toContain("语义搜索暂时不可用，当前仅按关键词匹配");

    // 整体截断标记与条目内容
    expect(within(card).getByTestId("mcp-preview-truncated-summary").textContent).toContain(
      "结果已截断",
    );
    const item1 = within(card).getByTestId("mcp-preview-item-p-1");
    expect(item1.textContent).toContain("排练厅复查记录");
    expect(item1.textContent).toContain("第 14–18 行");
    expect(item1.textContent).toContain("要点");
    expect(item1.textContent).toContain("关闭自动重发后连续试打十次通过");

    // 条目截断标记
    const item2 = within(card).getByTestId("mcp-preview-item-p-2");
    expect(item2.textContent).toContain("内容较长已自动截断");

    // 切至 L0 摘要
    const segmented = within(card).getByTestId("mcp-preview-detail-level");
    await user.click(within(segmented).getByText("摘要"));
    await waitFor(() =>
      expect(v38ApiClient.previewMcpQuery).toHaveBeenLastCalledWith(
        { query: "排练厅重复出票", detail_level: "l0", limit: 10, offset: 0 },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    expect(within(card).getByTestId("mcp-preview-item-p-1").textContent).toContain("摘要");
    expect(within(card).getByTestId("mcp-preview-item-p-1").textContent).toContain(
      "P18 重复出票根因为任务重发",
    );

    // 切至 L2 原文
    await user.click(within(segmented).getByText("原文"));
    await waitFor(() =>
      expect(v38ApiClient.previewMcpQuery).toHaveBeenLastCalledWith(
        { query: "排练厅重复出票", detail_level: "l2", limit: 10, offset: 0 },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    expect(within(card).getByTestId("mcp-preview-item-p-1").textContent).toContain("原文");
    expect(within(card).getByTestId("mcp-preview-item-p-1").textContent).toContain(
      "L14 编号 P18 打印队列在早晚班均出现重复投递。",
    );
  });

  it("UI-R10-03: distinguishes disabled vs authorized empty states, handles retry on error, and resets on clear or library switch", async () => {
    const ApiClientErrorCtor = (await import("@/lib/api-client")).ApiClientError;
    const user = userEvent.setup();
    vi.mocked(v38ApiClient.previewMcpQuery)
      .mockResolvedValueOnce(
        makePreviewResponse({
          enabled: false,
          allowed_dir_prefixes: [],
          items: [],
          total: 0,
          truncated: false,
        }),
      )
      .mockResolvedValueOnce(
        makePreviewResponse({
          enabled: true,
          allowed_dir_prefixes: ["运维排障"],
          items: [],
          total: 0,
          truncated: false,
        }),
      )
      .mockRejectedValueOnce(new ApiClientErrorCtor(500, "INTERNAL_ERROR", "试查服务异常"))
      .mockResolvedValueOnce(makePreviewResponse());

    const { queryClient } = renderWithHarness(<McpPreviewQueryCard />);
    const card = screen.getByTestId("mcp-preview-query-card");
    await user.click(within(within(card).getByTestId("mcp-test-mode-switch")).getByText("片段"));
    const input = within(card).getByTestId("mcp-preview-query-input");

    // 1. 未开放目录空态
    await user.type(input, "测试词");
    await user.click(within(card).getByTestId("btn-mcp-preview-search"));
    expect((await within(card).findByTestId("mcp-preview-empty")).textContent).toContain(
      "当前未开放任何目录，外部助手返回无结果",
    );

    // 2. 已开放目录但无匹配结果
    await user.click(within(card).getByTestId("btn-mcp-preview-search"));
    await waitFor(() =>
      expect(within(card).getByTestId("mcp-preview-empty").textContent).toContain(
        "当前授权范围内无匹配结果",
      ),
    );

    // 3. 请求失败展示就近重试 Alert，点击重试恢复
    await user.click(within(card).getByTestId("btn-mcp-preview-search"));
    const errorAlert = await within(card).findByTestId("mcp-preview-error");
    expect(errorAlert.textContent).toContain("试查服务异常");
    await user.click(within(card).getByTestId("btn-mcp-preview-retry"));
    await within(card).findByTestId("mcp-preview-item-p-1");

    // 4. 清空查询词立即重置结果
    await user.clear(input);
    expect(within(card).queryByTestId("mcp-preview-item-p-1")).toBeNull();

    // 5. 切库立即重置结果
    await user.type(input, "再次查询");
    await user.click(within(card).getByTestId("btn-mcp-preview-search"));
    await within(card).findByTestId("mcp-preview-item-p-1");
    bumpLibraryGeneration();
    queryClient.setQueryData(queryKeys.libraries, { active_library_id: "lib-2", libraries: [] });
    await waitFor(() => expect(within(card).queryByTestId("mcp-preview-item-p-1")).toBeNull());
  });

  it("UI-R10-03: preserves preview results on normal libraries refetch, but clears them when accessPolicy passage_exposure changes", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue(
      makeAccessPolicy(true, ["运维排障", "摄影笔记"]),
    );

    const { queryClient } = renderWithHarness(<McpPreviewQueryCard />);
    await waitFor(() => expect(apiClient.getAccessPolicy).toHaveBeenCalledTimes(1));

    const card = screen.getByTestId("mcp-preview-query-card");
    await user.click(within(within(card).getByTestId("mcp-test-mode-switch")).getByText("片段"));
    const input = within(card).getByTestId("mcp-preview-query-input");
    await user.type(input, "排练厅重复出票");
    await user.click(within(card).getByTestId("btn-mcp-preview-search"));
    await within(card).findByTestId("mcp-preview-item-p-1");

    // 正常窗口回焦 refetch ["libraries"]（仅 updated、libraryGeneration 未变）不应误清试查结果
    queryClient.setQueryData(queryKeys.libraries, { active_library_id: "lib-1", libraries: [] });
    expect(within(card).getByTestId("mcp-preview-item-p-1")).not.toBeNull();

    // 同页缩权/撤权导致 accessPolicy.passage_exposure 变化时立即清空旧结果
    queryClient.setQueryData(queryKeys.accessPolicy, makeAccessPolicy(false, []));
    await waitFor(() => expect(within(card).queryByTestId("mcp-preview-item-p-1")).toBeNull());
  });

  it("UI-R10-03: preserves preview results on settings refetch with unchanged ignore_paths, but clears when ignore_paths changes", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue(
      makeAccessPolicy(true, ["运维排障", "摄影笔记"]),
    );

    const { queryClient } = renderWithHarness(<McpPreviewQueryCard />);
    await waitFor(() => expect(apiClient.getSettings).toHaveBeenCalledTimes(1));

    const card = screen.getByTestId("mcp-preview-query-card");
    await user.click(within(within(card).getByTestId("mcp-test-mode-switch")).getByText("片段"));
    const input = within(card).getByTestId("mcp-preview-query-input");
    await user.type(input, "排练厅重复出票");
    await user.click(within(card).getByTestId("btn-mcp-preview-search"));
    await within(card).findByTestId("mcp-preview-item-p-1");

    // settings 刷新但 ignore_paths 未变（如 watcher_enabled 变化或 refetchOnWindowFocus）不应误清结果
    queryClient.setQueryData(queryKeys.settings, {
      ...SETTINGS_RESPONSE,
      watcher_enabled: false,
    });
    expect(within(card).getByTestId("mcp-preview-item-p-1")).not.toBeNull();

    // ignore_paths 新增条目时立即清空旧结果
    queryClient.setQueryData(queryKeys.settings, {
      ...SETTINGS_RESPONSE,
      ignore_paths: [
        ...SETTINGS_RESPONSE.ignore_paths,
        { source_root: "default", path_prefix: "运维排障" },
      ],
    });
    await waitFor(() => expect(within(card).queryByTestId("mcp-preview-item-p-1")).toBeNull());

    // 重新检索后，ignore_paths 移除条目时也立即清空旧结果
    await user.click(within(card).getByTestId("btn-mcp-preview-search"));
    await within(card).findByTestId("mcp-preview-item-p-1");
    queryClient.setQueryData(queryKeys.settings, {
      ...SETTINGS_RESPONSE,
      ignore_paths: [],
    });
    await waitFor(() => expect(within(card).queryByTestId("mcp-preview-item-p-1")).toBeNull());
  });

  it("v3.12 W2 (A): clicking result title passes uncommitted draft queryInput alongside submittedQuery to onOpenPassageDocument", async () => {
    const user = userEvent.setup();
    const onOpenPassageDocument = vi.fn();
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue(
      makeAccessPolicy(true, ["运维排障", "摄影笔记"]),
    );

    renderWithHarness(<McpPreviewQueryCard onOpenPassageDocument={onOpenPassageDocument} />);
    await waitFor(() => expect(apiClient.getAccessPolicy).toHaveBeenCalledTimes(1));

    const card = screen.getByTestId("mcp-preview-query-card");
    await user.click(within(within(card).getByTestId("mcp-test-mode-switch")).getByText("片段"));
    const input = within(card).getByTestId("mcp-preview-query-input");
    await user.type(input, "甲");
    await user.click(within(card).getByTestId("btn-mcp-preview-search"));
    const openBtn = await within(card).findByTestId("mcp-preview-open-p-1");

    fireEvent.change(input, { target: { value: "乙" } });
    await user.click(openBtn);

    expect(onOpenPassageDocument).toHaveBeenCalledTimes(1);
    expect(onOpenPassageDocument).toHaveBeenCalledWith({
      mode: "passage",
      documentId: "doc-1",
      startLine: 14,
      endLine: 18,
      passageId: "p-1",
      queryInput: "乙",
      submittedQuery: "甲",
      detailLevel: "l1",
    });
  });

  it("v3.12 W2 (B): restores draft queryInput, re-queries only submittedQuery once, consumes snapshot, and restores scrollTop & focus", async () => {
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue(
      makeAccessPolicy(true, ["运维排障", "摄影笔记"]),
    );
    const onReturnConsumed = vi.fn();
    const snapshot: McpReturnSnapshot = {
      accountId: null,
      libraryId: null,
      libraryGeneration: 0,
      queryInput: "乙",
      submittedQuery: "甲",
      detailLevel: "l1",
      targetPassageId: "p-1",
      documentId: "doc-1",
      startLine: 14,
      scrollTop: 240,
    };

    renderWithHarness(
      <div data-testid="settings-content-scroll" style={{ height: 200, overflowY: "auto" }}>
        <McpPreviewQueryCard
          pendingReturnSnapshot={snapshot}
          onReturnConsumed={onReturnConsumed}
          onOpenPassageDocument={vi.fn()}
        />
      </div>,
    );

    await waitFor(() => expect(v38ApiClient.previewMcpQuery).toHaveBeenCalledTimes(1));
    expect(v38ApiClient.previewMcpQuery).toHaveBeenCalledWith(
      { query: "甲", detail_level: "l1", limit: 10, offset: 0 },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(onReturnConsumed).toHaveBeenCalledTimes(1);

    const input = screen.getByTestId("mcp-preview-query-input") as HTMLInputElement;
    expect(input.value).toBe("乙");

    const openBtn = await screen.findByTestId("mcp-preview-open-p-1");
    await waitFor(() => {
      expect(screen.getByTestId("settings-content-scroll").scrollTop).toBe(240);
      expect(document.activeElement).toBe(openBtn);
    });
  });

  it("v3.12 W2 (C): falls back cleanly without crashing or keeping stale results when targetPassageId is missing on return", async () => {
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue(
      makeAccessPolicy(true, ["运维排障", "摄影笔记"]),
    );
    vi.mocked(v38ApiClient.previewMcpQuery).mockResolvedValueOnce(
      makePreviewResponse({ items: [], total: 0, truncated: false }),
    );
    const onReturnConsumed = vi.fn();
    const snapshot: McpReturnSnapshot = {
      accountId: null,
      libraryId: null,
      libraryGeneration: 0,
      queryInput: "乙",
      submittedQuery: "甲",
      detailLevel: "l1",
      targetPassageId: "p-1",
      documentId: "doc-1",
      startLine: 14,
      scrollTop: 240,
    };

    renderWithHarness(
      <div data-testid="settings-content-scroll" style={{ height: 200, overflowY: "auto" }}>
        <McpPreviewQueryCard
          pendingReturnSnapshot={snapshot}
          onReturnConsumed={onReturnConsumed}
          onOpenPassageDocument={vi.fn()}
        />
      </div>,
    );

    await waitFor(() => expect(v38ApiClient.previewMcpQuery).toHaveBeenCalledTimes(1));
    expect(onReturnConsumed).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("mcp-preview-empty")).not.toBeNull();
    expect(screen.queryByTestId("mcp-preview-open-p-1")).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByTestId("mcp-preview-query-card"));
    });
  });

  it("v3.12 W2 (D): waits for fresh post-mount accessPolicy and settings fetches before re-querying, even when stale cache exists", async () => {
    let resolvePolicy!: (val: GetAccessPolicyResponse) => void;
    let resolveSettings!: (val: GetSettingsResponse) => void;
    vi.mocked(apiClient.getAccessPolicy).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePolicy = resolve;
        }),
    );
    vi.mocked(apiClient.getSettings).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSettings = resolve;
        }),
    );

    const onReturnConsumed = vi.fn();
    const snapshot: McpReturnSnapshot = {
      accountId: null,
      libraryId: null,
      libraryGeneration: 0,
      queryInput: "乙",
      submittedQuery: "甲",
      detailLevel: "l1",
      targetPassageId: "p-1",
      documentId: "doc-1",
      startLine: 14,
      scrollTop: 240,
    };

    const queryClient = createInteractiveQueryClient();
    queryClient.setQueryData(
      queryKeys.accessPolicy,
      makeAccessPolicy(true, ["运维排障", "摄影笔记"]),
    );
    queryClient.setQueryData(queryKeys.settings, { ...SETTINGS_RESPONSE, ignore_paths: [] });

    render(
      <AntApp>
        <ToastApiBinding />
        <QueryClientProvider client={queryClient}>
          <div data-testid="settings-content-scroll" style={{ height: 200, overflowY: "auto" }}>
            <McpPreviewQueryCard
              pendingReturnSnapshot={snapshot}
              onReturnConsumed={onReturnConsumed}
              onOpenPassageDocument={vi.fn()}
            />
          </div>
        </QueryClientProvider>
      </AntApp>,
    );

    // 仅旧缓存就绪时不得提前触发重查
    expect(v38ApiClient.previewMcpQuery).not.toHaveBeenCalled();
    expect(onReturnConsumed).not.toHaveBeenCalled();

    // accessPolicy 先返回，但 settings 仍在拉取中：仍不得提前重查
    resolvePolicy(makeAccessPolicy(true, ["运维排障", "摄影笔记"]));
    await waitFor(() => expect(apiClient.getAccessPolicy).toHaveBeenCalledTimes(1));
    expect(v38ApiClient.previewMcpQuery).not.toHaveBeenCalled();

    // settings 随后返回（且 ignore_paths 与旧缓存不同）：等两份均就绪后仅重查 1 次且不被误清空
    resolveSettings(SETTINGS_RESPONSE);
    await waitFor(() => expect(v38ApiClient.previewMcpQuery).toHaveBeenCalledTimes(1));
    expect(v38ApiClient.previewMcpQuery).toHaveBeenCalledWith(
      { query: "甲", detail_level: "l1", limit: 10, offset: 0 },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(onReturnConsumed).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("mcp-preview-open-p-1")).not.toBeNull();
    expect((screen.getByTestId("mcp-preview-query-input") as HTMLInputElement).value).toBe("乙");
  });

  it("v3.12 W2 (E): preserves snapshot and draft on 500 policy error, then retries policy and restores on success", async () => {
    const ApiClientErrorCtor = (await import("@/lib/api-client")).ApiClientError;
    const user = userEvent.setup();
    vi.mocked(apiClient.getAccessPolicy)
      .mockRejectedValueOnce(new ApiClientErrorCtor(500, "INTERNAL_ERROR", "策略接口异常"))
      .mockResolvedValueOnce(makeAccessPolicy(true, ["运维排障", "摄影笔记"]));

    const onReturnConsumed = vi.fn();
    const snapshot: McpReturnSnapshot = {
      accountId: null,
      libraryId: null,
      libraryGeneration: 0,
      queryInput: "乙",
      submittedQuery: "甲",
      detailLevel: "l1",
      targetPassageId: "p-1",
      documentId: "doc-1",
      startLine: 14,
      scrollTop: 240,
    };

    renderWithHarness(
      <div data-testid="settings-content-scroll" style={{ height: 200, overflowY: "auto" }}>
        <McpPreviewQueryCard
          pendingReturnSnapshot={snapshot}
          onReturnConsumed={onReturnConsumed}
          onOpenPassageDocument={vi.fn()}
        />
      </div>,
    );

    const errorAlert = await screen.findByTestId("mcp-preview-error");
    expect(errorAlert.textContent).toContain("策略接口异常");
    const retryBtn = screen.getByTestId("btn-mcp-preview-retry");
    expect((screen.getByTestId("mcp-preview-query-input") as HTMLInputElement).value).toBe("乙");
    expect(v38ApiClient.previewMcpQuery).not.toHaveBeenCalled();
    expect(onReturnConsumed).not.toHaveBeenCalled();

    await user.click(retryBtn);

    await waitFor(() => expect(v38ApiClient.previewMcpQuery).toHaveBeenCalledTimes(1));
    expect(v38ApiClient.previewMcpQuery).toHaveBeenCalledWith(
      { query: "甲", detail_level: "l1", limit: 10, offset: 0 },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.queryByTestId("mcp-preview-error")).toBeNull();
    const openBtn = await screen.findByTestId("mcp-preview-open-p-1");
    await waitFor(() => {
      expect(document.activeElement).toBe(openBtn);
    });
    expect((screen.getByTestId("mcp-preview-query-input") as HTMLInputElement).value).toBe("乙");
    expect(onReturnConsumed).toHaveBeenCalledTimes(1);
  });
});
