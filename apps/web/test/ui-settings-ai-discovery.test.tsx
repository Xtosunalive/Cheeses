// @vitest-environment happy-dom
import { AiDiscoveryPanel } from "@/features/settings/AiDiscoveryPanel";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import { useUnsavedExitGuard } from "@/lib/unsaved-guard";
import type {
  AiStatusResponse,
  DocumentsTreeResponse,
  GetAccessPolicyResponse,
} from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createInteractiveQueryClient,
  expectSettingsPanelBlocks,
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
    getAiStatus: vi.fn(),
    runAiDiscovery: vi.fn(),
    updateAiPreferences: vi.fn(),
    getAccessPolicy: vi.fn(),
    updateAccessPolicy: vi.fn(),
    getDocumentsTree: vi.fn(),
  },
}));

const DISCOVERY_BUILTIN = "你是概念提炼器：只输出 JSON，逐条给出概念名、别名与出处定位。";
const WIKI_BUILTIN = "你是综述起草器：先给一句话定义，再列适用场景与常见误区。";

const AI_STATUS_READY: AiStatusResponse = {
  models: [
    {
      task: "discovery",
      base_url: "127.0.0.1:11434",
      model: "qwen2.5:14b",
      api_key_var: "CHEESES_AI_DISCOVERY_API_KEY_VAR",
      api_key_configured: true,
      enabled: true,
    },
    {
      task: "clustering",
      base_url: "",
      model: "",
      api_key_var: "",
      api_key_configured: false,
      enabled: false,
    },
    {
      task: "wiki",
      base_url: "",
      model: "",
      api_key_var: "",
      api_key_configured: false,
      enabled: false,
    },
  ],
  last_run: null,
  pending_delta_docs_count: 3,
  ai_preferences: {
    enable_synonym_clustering: true,
    enable_relation_candidates: true,
    discovery_prompt_prefix: "",
    wiki_prompt_prefix: "",
  },
  builtin_prompts: { discovery: DISCOVERY_BUILTIN, wiki: WIKI_BUILTIN },
};

const AI_STATUS_SLOT_DISABLED: AiStatusResponse = {
  ...AI_STATUS_READY,
  models: AI_STATUS_READY.models.map((slot) =>
    slot.task === "discovery" ? { ...slot, enabled: false, api_key_configured: false } : slot,
  ),
};

const DISCOVERY_RESULT = {
  run_id: "run-1",
  status: "completed",
  processed_docs: 2,
  pending_concepts_added: 4,
  clusters_added: 1,
  pending_relations_added: 2,
  pii_redacted_count: 1,
  pii_skipped_count: 0,
  filtered_hallucination_count: 0,
} as const;

/** v1.3 生效态访问策略夹具（ADR-073；migrated_from_legacy 按用例覆盖）。 */
function accessPolicyResponse(
  overrides?: Partial<Pick<GetAccessPolicyResponse, "migrated_from_legacy">> & {
    allowedDirPrefixes?: string[];
    allowedDocIds?: string[];
    allowedDomainIds?: string[];
  },
): GetAccessPolicyResponse {
  return {
    access_policy: {
      ai_processing: {
        allowed_dir_prefixes: overrides?.allowedDirPrefixes ?? [],
        allowed_doc_ids: overrides?.allowedDocIds ?? [],
      },
      mcp_exposure: { allowed_domain_ids: overrides?.allowedDomainIds ?? [] },
    },
    migrated_from_legacy: overrides?.migrated_from_legacy ?? false,
    ontology_version: 2,
  };
}

const DOC_TREE: DocumentsTreeResponse = {
  tree: [
    {
      kind: "dir",
      name: "interviews",
      path: "interviews",
      children: [
        {
          kind: "file",
          name: "a.md",
          path: "interviews/a.md",
          document_id: "doc-1",
          status: "synced",
        },
      ],
    },
  ],
  items: [],
  total: 1,
  drifted_count: 0,
};

function Harness({ children }: { children: React.ReactNode }) {
  return (
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>{children}</QueryClientProvider>
    </AntApp>
  );
}

/** 统一挂载到带 QueryClient 与 Toast 的壳上，用例内只写被测面板。 */
function mount(node: React.ReactNode) {
  return render(<Harness>{node}</Harness>);
}

/** 触发一次受守卫的路由跳转：离开确认文案即逐项列出当前脏会话的提示语。 */
function LeaveProbe() {
  const { guardRoute } = useUnsavedExitGuard();
  return (
    <button type="button" onClick={() => guardRoute(() => undefined, null)}>
      probe-leave
    </button>
  );
}

describe("SPEC settings → 语义编译 panel (M9 / ADR-058 / ADR-064 / ADR-073 / 契约 07 §2.2)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getAiStatus).mockReset();
    vi.mocked(apiClient.getAiStatus).mockResolvedValue(AI_STATUS_READY);
    vi.mocked(apiClient.runAiDiscovery).mockReset();
    vi.mocked(apiClient.runAiDiscovery).mockResolvedValue({ ...DISCOVERY_RESULT });
    vi.mocked(apiClient.updateAiPreferences).mockReset();
    vi.mocked(apiClient.updateAiPreferences).mockImplementation(async (patch) => ({
      ai_preferences: { ...AI_STATUS_READY.ai_preferences, ...patch },
    }));
    vi.mocked(apiClient.getAccessPolicy).mockReset();
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue(accessPolicyResponse());
    vi.mocked(apiClient.updateAccessPolicy).mockReset();
    vi.mocked(apiClient.updateAccessPolicy).mockImplementation(async () => ({
      access_policy: accessPolicyResponse().access_policy,
      ontology_version: 3,
    }));
    vi.mocked(apiClient.getDocumentsTree).mockReset();
    vi.mocked(apiClient.getDocumentsTree).mockResolvedValue(DOC_TREE);
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("renders the five ADR-083 cards in dependency order (allowlist → prefs → prompts → status) when cloud discovery model is ready", async () => {
    mount(<AiDiscoveryPanel />);

    const panel = screen.getByTestId("settings-ai-discovery-panel");
    await within(panel).findByTestId("btn-run-incremental-discovery");
    // ADR-083 上游 → 下游依赖序：允许范围 → 策略开关 → 概念提炼指令 → 概念综述指令 → 编译状态
    expectSettingsPanelBlocks(panel, [
      ["ai-scope-card", "允许范围"],
      ["ai-preferences-card", "策略开关"],
      ["ai-prompt-card-discovery", "概念提炼指令"],
      ["ai-prompt-card-wiki", "概念综述指令"],
      ["ai-status-card", "编译状态"],
    ]);
    expect(screen.queryByTestId("ai-discovery-slot-disabled-hint")).toBeNull();
    expect(screen.queryByTestId("ai-scope-migrated-hint")).toBeNull();
    expect(screen.queryByTestId("ai-models-card")).toBeNull();

    const statusCard = within(panel).getByTestId("ai-status-card");
    expect(within(statusCard).getByTestId("ai-status-last-run").textContent).toContain("尚未运行");
    expect(within(statusCard).getByTestId("btn-run-incremental-discovery").textContent).toBe(
      "立即扫描",
    );
    expect(within(statusCard).getByTestId("ai-status-pending-delta").textContent).toContain("3 篇");
    expect(within(panel).getByTestId("ai-preferences-card").textContent).toContain(
      "同义词归并建议",
    );
    expect(within(panel).getByTestId("ai-preferences-card").textContent).toContain("候选关系抽取");
  });

  it("hides ai-scope-card structurally for local_loopback model and shows pii_skipped_docs_count when > 0 (ADR-083)", async () => {
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      ...AI_STATUS_READY,
      pending_delta_docs_count: 0,
      pii_skipped_docs_count: 2,
      discovery_egress: "local_loopback",
    });
    mount(<AiDiscoveryPanel />);

    const panel = screen.getByTestId("settings-ai-discovery-panel");
    await within(panel).findByTestId("btn-run-incremental-discovery");
    expect(within(panel).queryByTestId("ai-scope-card")).toBeNull();
    expectSettingsPanelBlocks(panel, [
      ["ai-preferences-card", "策略开关"],
      ["ai-prompt-card-discovery", "概念提炼指令"],
      ["ai-prompt-card-wiki", "概念综述指令"],
      ["ai-status-card", "编译状态"],
    ]);
    expect(within(panel).getByTestId("ai-status-pending-delta").textContent).toContain("0 篇");
    expect(within(panel).getByTestId("ai-status-pii-skipped").textContent).toContain("2 篇");
  });

  it("btn-run-incremental-discovery calls runAiDiscovery with incremental scope and toasts the result counts", async () => {
    const user = userEvent.setup();
    mount(<AiDiscoveryPanel />);

    const button = await screen.findByTestId("btn-run-incremental-discovery");
    expect(button.getAttribute("disabled")).toBeNull();
    await user.click(button);

    await waitFor(() =>
      expect(apiClient.runAiDiscovery).toHaveBeenCalledWith({ scope: "incremental_authorized" }),
    );
    const toast = await screen.findByTestId("app-toast");
    expect(toast.textContent).toContain("发现完成");
    expect(toast.textContent).toContain("新增待确认概念 4 条");
    expect(toast.textContent).toContain("归并建议 1 组");
    expect(toast.textContent).toContain("候选关系 2 条");
  });

  it("downgrades the result toast to a warning listing incomplete batches when incomplete_batches is non-zero (v2.0 M18 / ADR-093 / 契约 07 §4.2)", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.runAiDiscovery).mockResolvedValue({
      ...DISCOVERY_RESULT,
      incomplete_batches: 2,
    });
    mount(<AiDiscoveryPanel />);

    await user.click(await screen.findByTestId("btn-run-incremental-discovery"));
    const toast = await screen.findByTestId("app-toast");
    await waitFor(() => expect(toast.textContent).toContain("发现完成"));
    // 非零 incomplete_batches → 警告形态且明示「补齐/截断作废」，绝不静默
    expect(toast.textContent).toContain("2 个批次未完成（补齐/截断作废）");
    expect(toast.textContent).toContain("相关文档可重新运行发现");
  });

  it("reports an honest error toast instead of completion when status is failed (v2.0 M18 / ADR-093)", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.runAiDiscovery).mockResolvedValue({
      ...DISCOVERY_RESULT,
      status: "failed",
    });
    mount(<AiDiscoveryPanel />);

    await user.click(await screen.findByTestId("btn-run-incremental-discovery"));
    const toast = await screen.findByTestId("app-toast");
    await waitFor(() => expect(toast.textContent).toContain("发现失败"));
    // 失败态绝不伪装完成：完成摘要与计数一律不出现
    expect(toast.textContent).not.toContain("发现完成");
    expect(toast.textContent).not.toContain("新增待确认概念");
  });

  it("hides all downstream cards and shows only the model-setup guidance when the discovery model is not configured (ADR-083)", async () => {
    vi.mocked(apiClient.getAiStatus).mockResolvedValue(AI_STATUS_SLOT_DISABLED);
    const onNavigatePanel = vi.fn();
    const user = userEvent.setup();
    mount(<AiDiscoveryPanel onNavigatePanel={onNavigatePanel} />);

    const hint = await screen.findByTestId("ai-discovery-slot-disabled-hint");
    expect(hint.textContent).toContain("发现模型未配置");
    const panel = screen.getByTestId("settings-ai-discovery-panel");
    // 对齐 auto-ontology SemanticCompilationForm：上游未配模型时隐藏下游全部卡片
    expect(within(panel).queryByTestId("ai-scope-card")).toBeNull();
    expect(within(panel).queryByTestId("ai-status-card")).toBeNull();
    expect(within(panel).queryByTestId("ai-preferences-card")).toBeNull();
    expect(within(panel).queryByTestId("ai-prompt-card-discovery")).toBeNull();
    expect(within(panel).queryByTestId("ai-prompt-card-wiki")).toBeNull();

    await user.click(within(panel).getByTestId("link-goto-models"));
    expect(onNavigatePanel).toHaveBeenCalledWith("models");
    expect(apiClient.runAiDiscovery).not.toHaveBeenCalled();
  });

  it("shows a closable migrated hint above the cards when GET access-policy reports migrated_from_legacy", async () => {
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue(
      accessPolicyResponse({ migrated_from_legacy: true }),
    );
    const user = userEvent.setup();
    mount(<AiDiscoveryPanel />);

    // 旧库保守迁移提示条：页顶、可关闭、不占卡，引导核对「允许范围」并保存一次
    const hint = await screen.findByTestId("ai-scope-migrated-hint");
    expect(hint.textContent).toContain("保守迁移");
    expect(hint.textContent).toContain("允许范围");
    expect(within(hint).getByRole("button")).not.toBeNull();

    await user.click(within(hint).getByRole("button"));
    // happy-dom 不派发真实 CSS 过渡事件：每轮轮询补发 transitionend 让 rc-motion 完成
    // 离场（高负载下离场定时器可能被推迟，单次补发 + 默认 1s 会偶发超时，故放宽至 3s）
    flushModalMotion();
    await waitFor(
      () => {
        for (const node of document.querySelectorAll(".ant-alert, [data-show]")) {
          node.dispatchEvent(new Event("transitionend"));
        }
        expect(screen.queryByTestId("ai-scope-migrated-hint")).toBeNull();
      },
      { timeout: 3000 },
    );
  });

  it("migrated hint disappears in place after saving the ai scope (cache flips migrated_from_legacy)", async () => {
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue(
      accessPolicyResponse({ migrated_from_legacy: true }),
    );
    const user = userEvent.setup();
    mount(<AiDiscoveryPanel />);

    await screen.findByTestId("ai-scope-migrated-hint");
    // 勾选目录并保存：PATCH 成功即写盘固化，迁移标记随缓存就地收敛
    await user.click(screen.getByTestId("zone-dir-check-interviews"));
    await user.click(screen.getByTestId("btn-save-ai-scope"));
    await waitFor(() => expect(apiClient.updateAccessPolicy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId("ai-scope-migrated-hint")).toBeNull());
  });

  it("btn-save-ai-scope stays clean-state disabled and PATCHes the whole ai_processing block with checked dirs", async () => {
    const user = userEvent.setup();
    mount(<AiDiscoveryPanel />);

    const saveButton = await screen.findByTestId("btn-save-ai-scope");
    expect(saveButton.getAttribute("disabled")).not.toBeNull();

    // 允许范围卡复用 ZoneDocTreePicker：勾选目录 → 脏态启用保存 → 整块提交 ai_processing
    await user.click(screen.getByTestId("zone-dir-check-interviews"));
    expect(saveButton.getAttribute("disabled")).toBeNull();

    await user.click(saveButton);
    await waitFor(() => expect(apiClient.updateAccessPolicy).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.updateAccessPolicy).mock.calls[0]?.[0]).toEqual({
      ai_processing: { allowed_dir_prefixes: ["interviews"], allowed_doc_ids: [] },
    });
    expect(await screen.findByTestId("app-toast").then((node) => node.textContent)).toContain(
      "已保存",
    );
    // 保存成功后基线更新：保存钮回到不可点
    await waitFor(() => expect(saveButton.getAttribute("disabled")).not.toBeNull());
    // 绝不夹带 mcp_exposure 子块
    const payload = vi.mocked(apiClient.updateAccessPolicy).mock.calls[0]?.[0] as Record<
      string,
      unknown
    >;
    expect(payload).not.toHaveProperty("mcp_exposure");
  });

  it("collecting a single file via the picker submits allowed_doc_ids and keeps dir prefixes empty", async () => {
    const user = userEvent.setup();
    mount(<AiDiscoveryPanel />);

    await screen.findByTestId("btn-save-ai-scope");
    await user.click(screen.getByTestId("zone-dir-toggle-interviews"));
    // 勾选已允许目录下的单文件：拆包展开后目录退场、仅保留单文档
    await user.click(screen.getByTestId("zone-file-check-interviews/a.md"));

    await user.click(screen.getByTestId("btn-save-ai-scope"));
    await waitFor(() => expect(apiClient.updateAccessPolicy).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.updateAccessPolicy).mock.calls[0]?.[0]).toEqual({
      ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: ["doc-1"] },
    });
  });

  it("pref-switch-synonym sends a single-field patch { enable_synonym_clustering: false } on toggle", async () => {
    const user = userEvent.setup();
    mount(<AiDiscoveryPanel />);

    const synonymSwitch = await screen.findByTestId("pref-switch-synonym");
    expect(synonymSwitch.getAttribute("aria-checked")).toBe("true");
    await user.click(synonymSwitch);

    await waitFor(() =>
      expect(apiClient.updateAiPreferences).toHaveBeenCalledWith({
        enable_synonym_clustering: false,
      }),
    );
    expect(await screen.findByTestId("app-toast").then((node) => node.textContent)).toContain(
      "已保存",
    );
    // 单一变更来源：本次切换绝不夹带其他字段
    expect(apiClient.updateAiPreferences).toHaveBeenCalledTimes(1);
  });

  it("btn-save-ai-preferences persists only the discovery prompt prefix and only when that card is dirty", async () => {
    const user = userEvent.setup();
    mount(<AiDiscoveryPanel />);

    const saveButton = await screen.findByTestId("btn-save-ai-preferences");
    expect(saveButton.getAttribute("disabled")).not.toBeNull();

    await user.type(screen.getByTestId("ai-discovery-prefix-input"), "优先使用论文原文措辞");

    expect(saveButton.getAttribute("disabled")).toBeNull();
    // 只改了提炼卡：综述卡的保存保持不可点（两张指令卡脏态彼此独立）
    expect(screen.getByTestId("btn-save-wiki-prompt").getAttribute("disabled")).not.toBeNull();
    await user.click(saveButton);

    await waitFor(() =>
      expect(apiClient.updateAiPreferences).toHaveBeenCalledWith({
        discovery_prompt_prefix: "优先使用论文原文措辞",
      }),
    );
    expect(await screen.findByTestId("app-toast").then((node) => node.textContent)).toContain(
      "已保存",
    );
    // 保存只提交本卡字段：绝不夹带另一张指令卡的内容
    expect(apiClient.updateAiPreferences).toHaveBeenCalledTimes(1);
    // 保存成功后基线更新：按钮回到不可点（无未保存修改）
    await waitFor(() =>
      expect(screen.getByTestId("btn-save-ai-preferences").getAttribute("disabled")).not.toBeNull(),
    );
  });

  it("btn-save-wiki-prompt persists only the wiki prompt prefix with its own dirty state", async () => {
    const user = userEvent.setup();
    mount(<AiDiscoveryPanel />);

    const discoverySave = await screen.findByTestId("btn-save-ai-preferences");
    const wikiSave = screen.getByTestId("btn-save-wiki-prompt");
    expect(wikiSave.getAttribute("disabled")).not.toBeNull();

    await user.type(screen.getByTestId("ai-wiki-prefix-input"), "控制在 200 字以内");

    expect(wikiSave.getAttribute("disabled")).toBeNull();
    expect(discoverySave.getAttribute("disabled")).not.toBeNull();
    await user.click(wikiSave);

    await waitFor(() =>
      expect(apiClient.updateAiPreferences).toHaveBeenCalledWith({
        wiki_prompt_prefix: "控制在 200 字以内",
      }),
    );
    expect(apiClient.updateAiPreferences).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByTestId("btn-save-wiki-prompt").getAttribute("disabled")).not.toBeNull(),
    );
  });

  it.each([
    {
      card: "概念提炼指令",
      inputTestId: "ai-discovery-prefix-input",
      saveTestId: "btn-save-ai-preferences",
      otherCardSubject: /概念综述指令」的未保存修改/,
    },
    {
      card: "概念综述指令",
      inputTestId: "ai-wiki-prefix-input",
      saveTestId: "btn-save-wiki-prompt",
      otherCardSubject: /概念提炼指令」的未保存修改/,
    },
  ])(
    "registers an unsaved guard naming only the $card card when only that card is dirty",
    async ({ card, inputTestId, saveTestId, otherCardSubject }) => {
      const user = userEvent.setup();
      mount(
        <>
          <AiDiscoveryPanel />
          <LeaveProbe />
        </>,
      );

      await screen.findByTestId(saveTestId);
      await user.type(screen.getByTestId(inputTestId), "草稿");
      await user.click(screen.getByRole("button", { name: "probe-leave" }));

      // 两张指令卡各自注册未保存守卫：提示语写明是哪张卡，且不牵连另一张
      expect(await screen.findByText(new RegExp(`语义编译「${card}」的未保存修改`))).not.toBeNull();
      expect(screen.queryByText(otherCardSubject)).toBeNull();
    },
  );

  it("renders each card's own builtin system rules behind its own collapse", async () => {
    const user = userEvent.setup();
    mount(<AiDiscoveryPanel />);

    const discoveryCard = await screen.findByTestId("ai-prompt-card-discovery");
    const wikiCard = screen.getByTestId("ai-prompt-card-wiki");
    // 原合并折叠区已退役，两张指令卡各带一个「内置系统规则」折叠
    expect(screen.queryByTestId("builtin-prompts-collapse")).toBeNull();
    expect(within(discoveryCard).getByTestId("builtin-prompt-collapse-discovery")).not.toBeNull();
    expect(within(wikiCard).getByTestId("builtin-prompt-collapse-wiki")).not.toBeNull();

    // 各自独立：展开提炼卡只显示提炼内置文本，综述卡保持折叠
    await user.click(within(discoveryCard).getByText("内置系统规则"));
    expect(await within(discoveryCard).findByText(DISCOVERY_BUILTIN)).not.toBeNull();
    expect(within(discoveryCard).queryByText(WIKI_BUILTIN)).toBeNull();
    expect(within(wikiCard).queryByText(DISCOVERY_BUILTIN)).toBeNull();
    expect(within(wikiCard).queryByText(WIKI_BUILTIN)).toBeNull();

    // 展开综述卡后两段内置文本各只出现一次，且各自只在自己的卡内
    await user.click(within(wikiCard).getByText("内置系统规则"));
    expect(await within(wikiCard).findByText(WIKI_BUILTIN)).not.toBeNull();
    expect(within(wikiCard).queryByText(DISCOVERY_BUILTIN)).toBeNull();
    expect(screen.getAllByText(DISCOVERY_BUILTIN)).toHaveLength(1);
    expect(screen.getAllByText(WIKI_BUILTIN)).toHaveLength(1);
  });

  it("omits both builtin collapses when the server sends no builtin prompts", async () => {
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      ...AI_STATUS_READY,
      builtin_prompts: undefined,
    });
    mount(<AiDiscoveryPanel />);

    await screen.findByTestId("btn-save-ai-preferences");
    expect(screen.queryByTestId("builtin-prompt-collapse-discovery")).toBeNull();
    expect(screen.queryByTestId("builtin-prompt-collapse-wiki")).toBeNull();
  });
});
