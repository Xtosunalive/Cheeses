// @vitest-environment happy-dom
import { AliasGlossaryDrawer } from "@/features/glossary/AliasGlossaryDrawer";
import { GlossaryDomainSidebar } from "@/features/glossary/GlossaryDomainSidebar";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { AuthProvider } from "@/lib/auth-context";
import { ToastApiBinding } from "@/lib/toast";
import type { AliasGlossaryResponse, AuthStatusResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import type { ReactNode } from "react";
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
    getAuthStatus: vi.fn(),
    listAliasGlossary: vi.fn(),
    createAliasGlossaryEntry: vi.fn(),
    updateAliasGlossaryEntry: vi.fn(),
    removeAliasGlossaryEntry: vi.fn(),
  },
}));

const OWNER_AUTH: AuthStatusResponse = {
  auth_mode: "required",
  authenticated: true,
  needs_bootstrap: false,
  oidc_enabled: false,
  account: { account_id: "acc-owner", username: "owner", system_role: "owner" },
  user: { user_id: "u-owner", name: "负责人", department_id: null, role_title: "Owner", email: "" },
  steward_domain_ids: [],
};

const CONTRIBUTOR_AUTH: AuthStatusResponse = {
  ...OWNER_AUTH,
  account: { account_id: "acc-contrib", username: "alice", system_role: "contributor" },
  user: { user_id: "u-alice", name: "成员甲", department_id: null, role_title: "Dev", email: "" },
};

const KAFKA_ENTRY = {
  canonical: "Apache Kafka",
  aliases: ["Kafka", "kafka 集群"],
  description: "分布式消息系统",
};

const GLOSSARY_RESPONSE: AliasGlossaryResponse = {
  items: [KAFKA_ENTRY],
  ontology_version: 3,
};

function renderWithAuth(node: ReactNode, withAuthProvider = false) {
  const qc = createInteractiveQueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <AntApp>
        <ToastApiBinding />
        {withAuthProvider ? <AuthProvider>{node}</AuthProvider> : node}
      </AntApp>
    </QueryClientProvider>,
  );
}

/**
 * happy-dom 不触发真实 CSS transition 事件，AntD 抽屉的 rc-motion leave 动画会永久挂起；
 * 给抽屉运动节点补发合成 transitionend 使其完整卸载（同 helpers/ui-test-utils 的
 * flushModalMotion，按 Drawer 运动节点集合扩展）。
 */
function flushDrawerMotion(): void {
  for (const node of document.querySelectorAll(
    ".ant-drawer, .ant-drawer-mask, .ant-drawer-content-wrapper, .ant-drawer-container",
  )) {
    node.dispatchEvent(new Event("transitionend"));
  }
}

describe("M25 AliasGlossaryDrawer", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
    vi.mocked(apiClient.getAuthStatus).mockResolvedValue(OWNER_AUTH);
    vi.mocked(apiClient.listAliasGlossary).mockResolvedValue(GLOSSARY_RESPONSE);
  });

  afterEach(() => {
    cleanup();
  });

  it("opens from the sidebar entry and renders the canonical table read-only with zero jargon", async () => {
    // v3.5 M32（ADR-110 ①）：别名词典属全库配置，入口自列表工具条下沉到左侧二级栏底部，
    // 三个作用域位置一致（「待我处理」视图同样可达）
    renderWithAuth(
      <GlossaryDomainSidebar
        domains={[]}
        scope={{ kind: "pending" }}
        pendingCount={0}
        isOwner={true}
        onSelectScope={vi.fn()}
        onCreateDomain={vi.fn()}
        onOpenConceptTypes={vi.fn()}
        onOpenAliasGlossary={vi.fn()}
      />,
      false,
    );
    expect(screen.getByTestId("btn-open-alias-glossary-drawer")).not.toBeNull();

    cleanup();
    renderWithAuth(<AliasGlossaryDrawer open onClose={vi.fn()} />, true);
    const row = await screen.findByTestId("alias-glossary-row");
    expect(within(row).getByText("Apache Kafka")).not.toBeNull();
    expect(within(row).getByText("Kafka")).not.toBeNull();
    expect(within(row).getByText("kafka 集群")).not.toBeNull();
    expect(within(row).getByText("分布式消息系统")).not.toBeNull();
    // 表列「规范词 / 别名 / 说明」，零底层黑话（不出现 canonical / ontology_version / VAL）
    expect(screen.getByText("规范词")).not.toBeNull();
    expect(screen.getByText("别名")).not.toBeNull();
    expect(screen.getByText("说明")).not.toBeNull();
    expect(screen.queryByText(/canonical/)).toBeNull();
    expect(screen.queryByText(/ontology_version/)).toBeNull();
    expect(screen.queryByText(/VAL-/)).toBeNull();
  });

  it("owner registers an entry with multi-value aliases and surfaces 422 inline without external toast", async () => {
    vi.mocked(apiClient.createAliasGlossaryEntry).mockRejectedValue(
      new (ApiClientError as new (s: number, c: string, m: string) => ApiClientError)(
        422,
        "VALIDATION_ERROR",
        "别名「Kafka」与已有规范词撞名",
      ),
    );

    const user = userEvent.setup();
    renderWithAuth(<AliasGlossaryDrawer open onClose={vi.fn()} />, true);

    await screen.findByTestId("alias-glossary-row");
    await user.click(screen.getByTestId("btn-add-alias-glossary"));
    expect(screen.getByTestId("alias-glossary-create-form")).not.toBeNull();

    await user.type(screen.getByTestId("alias-glossary-input-canonical"), "Flink");
    await user.type(screen.getByTestId("alias-glossary-alias-input"), "FlinkSQL");
    await user.click(screen.getByTestId("btn-add-alias-glossary-alias"));
    await user.type(screen.getByTestId("alias-glossary-input-description"), "流计算引擎");
    await user.click(screen.getByTestId("btn-save-alias-glossary"));

    await waitFor(() => {
      expect(apiClient.createAliasGlossaryEntry).toHaveBeenCalledWith({
        canonical: "Flink",
        aliases: ["FlinkSQL"],
        description: "流计算引擎",
      });
    });
    // 校验失败就地展示，不弹外部 Toast
    expect(await screen.findByText("别名「Kafka」与已有规范词撞名")).not.toBeNull();
    expect(screen.queryByTestId("app-toast")).toBeNull();
  });

  it("edits aliases and description with immutable canonical via PUT", async () => {
    vi.mocked(apiClient.updateAliasGlossaryEntry).mockResolvedValue({
      items: [{ ...KAFKA_ENTRY, aliases: ["Kafka"] }],
      ontology_version: 4,
    });

    const user = userEvent.setup();
    renderWithAuth(<AliasGlossaryDrawer open onClose={vi.fn()} />, true);

    await screen.findByTestId("alias-glossary-row");
    await user.click(screen.getByTestId("btn-edit-alias-glossary-Apache Kafka"));
    expect(screen.getByTestId("alias-glossary-edit-form")).not.toBeNull();
    expect(
      (screen.getByTestId("alias-glossary-input-canonical") as HTMLInputElement).disabled,
    ).toBe(true);

    await user.click(screen.getByTestId("btn-save-alias-glossary"));
    await waitFor(() => {
      expect(apiClient.updateAliasGlossaryEntry).toHaveBeenCalledWith("Apache Kafka", {
        aliases: ["Kafka", "kafka 集群"],
        description: "分布式消息系统",
      });
    });
    const toastNode = await screen.findByTestId("app-toast");
    expect(toastNode.textContent).toContain("已更新别名词典表项");
  });

  it("deletes an entry only after Popconfirm with consequence and shows nearby toast", async () => {
    vi.mocked(apiClient.removeAliasGlossaryEntry).mockResolvedValue({
      items: [],
      ontology_version: 4,
    });

    const user = userEvent.setup();
    renderWithAuth(<AliasGlossaryDrawer open onClose={vi.fn()} />, true);

    await screen.findByTestId("alias-glossary-row");
    await user.click(screen.getByTestId("btn-delete-alias-glossary-Apache Kafka"));

    expect(apiClient.removeAliasGlossaryEntry).not.toHaveBeenCalled();
    expect(await screen.findByText("确认删除「Apache Kafka」的词典表项？")).not.toBeNull();
    expect(screen.getByText(/别名兜底召回立即失效/)).not.toBeNull();

    await user.click(await screen.findByRole("button", { name: "确认删除" }));
    await waitFor(() => {
      expect(apiClient.removeAliasGlossaryEntry).toHaveBeenCalledWith("Apache Kafka");
    });
    const toastNode = await screen.findByTestId("app-toast");
    expect(toastNode.textContent).toContain("已删除别名词典表项");
  });

  it("hides owner maintenance controls for non-Owner and keeps read-only view", async () => {
    vi.mocked(apiClient.getAuthStatus).mockResolvedValue(CONTRIBUTOR_AUTH);

    renderWithAuth(<AliasGlossaryDrawer open onClose={vi.fn()} />, true);
    await waitFor(() => {
      expect(apiClient.getAuthStatus).toHaveBeenCalled();
    });
    const row = await screen.findByTestId("alias-glossary-row");
    expect(within(row).getByText("Apache Kafka")).not.toBeNull();
    expect(screen.queryByTestId("btn-add-alias-glossary")).toBeNull();
    expect(screen.queryByTestId("btn-edit-alias-glossary-Apache Kafka")).toBeNull();
    expect(screen.queryByTestId("btn-delete-alias-glossary-Apache Kafka")).toBeNull();
  });

  it("shows scope guidance and read-only overlap hint when canonical matches an existing concept (#318)", async () => {
    renderWithAuth(
      <AliasGlossaryDrawer open onClose={vi.fn()} existingConceptNames={["apache kafka"]} />,
      true,
    );
    const drawer = await screen.findByTestId("alias-glossary-drawer");
    expect(drawer.textContent).toContain("仅维护不绑定概念的全局同义映射");
    const overlapHint = await screen.findByTestId("alias-glossary-concept-overlap-Apache Kafka");
    expect(overlapHint.textContent).toContain("已存在同名概念，建议在概念页维护");
  });

  it("switches to read-only '来自概念' tab, displays concept aliases, and jumps to concept detail (#318)", async () => {
    const onOpenConcept = vi.fn();
    const user = userEvent.setup();
    renderWithAuth(
      <AliasGlossaryDrawer
        open
        onClose={vi.fn()}
        conceptAliases={[
          { id: "c-arch", name: "体系架构", aliases: ["系统架构", "架构设计"] },
          { id: "c-sync", name: "增量同步", aliases: ["Delta Sync"] },
        ]}
        onOpenConcept={onOpenConcept}
      />,
      true,
    );

    await screen.findByTestId("alias-glossary-row");
    const segmented = screen.getByTestId("alias-glossary-tab-segmented");
    expect(segmented.textContent).toContain("全局词典 1");
    expect(segmented.textContent).toContain("来自概念 2");

    await user.click(within(segmented).getByText("来自概念 2"));
    const table = await screen.findByTestId("alias-glossary-concepts-table");
    expect(table.textContent).toContain("体系架构");
    expect(table.textContent).toContain("系统架构");
    expect(table.textContent).toContain("架构设计");
    expect(table.textContent).toContain("增量同步");
    expect(table.textContent).toContain("Delta Sync");

    await user.click(screen.getByTestId("alias-glossary-open-concept-c-arch"));
    expect(onOpenConcept).toHaveBeenCalledWith("c-arch");

    // 点击顶部 + 号应切回「全局词典」并展开新增表单
    await user.click(screen.getByTestId("btn-add-alias-glossary"));
    expect(await screen.findByTestId("alias-glossary-create-form")).not.toBeNull();
  });

  it("allows non-Owner to inspect '来自概念' read-only and jump to concept detail (#318)", async () => {
    vi.mocked(apiClient.getAuthStatus).mockResolvedValue(CONTRIBUTOR_AUTH);
    const onOpenConcept = vi.fn();
    const user = userEvent.setup();
    renderWithAuth(
      <AliasGlossaryDrawer
        open
        onClose={vi.fn()}
        conceptAliases={[{ id: "c-arch", name: "体系架构", aliases: ["系统架构"] }]}
        onOpenConcept={onOpenConcept}
      />,
      true,
    );

    await screen.findByTestId("alias-glossary-row");
    expect(screen.queryByTestId("btn-add-alias-glossary")).toBeNull();
    await user.click(
      within(screen.getByTestId("alias-glossary-tab-segmented")).getByText("来自概念 1"),
    );
    await user.click(await screen.findByTestId("alias-glossary-open-concept-c-arch"));
    expect(onOpenConcept).toHaveBeenCalledWith("c-arch");
  });

  it("protects dirty inline edits when switching tabs or clicking '+' (#318)", async () => {
    const user = userEvent.setup();
    renderWithAuth(
      <AliasGlossaryDrawer
        open
        onClose={vi.fn()}
        conceptAliases={[{ id: "c-arch", name: "体系架构", aliases: ["系统架构"] }]}
      />,
      true,
    );

    await screen.findByTestId("alias-glossary-row");
    await user.click(screen.getByTestId("btn-edit-alias-glossary-Apache Kafka"));
    await user.type(screen.getByTestId("alias-glossary-input-description"), "补充");

    // 切换页签时弹确认，点「继续编辑」保留表单
    await user.click(
      within(screen.getByTestId("alias-glossary-tab-segmented")).getByText("来自概念 1"),
    );
    expect(await screen.findByText("切换页签后当前别名词典表项的改动将丢失。")).not.toBeNull();
    await user.click(await screen.findByRole("button", { name: "继续编辑" }));
    expect(screen.getByTestId("alias-glossary-edit-form")).not.toBeNull();

    // 点击顶部 + 号同样触发脏表单确认，确认后放弃并打开新建表单
    await user.click(screen.getByTestId("btn-add-alias-glossary"));
    expect(await screen.findByText("新建表项后当前未保存的改动将丢失。")).not.toBeNull();
    await user.click(await screen.findByRole("button", { name: "放弃并新建" }));
    expect(await screen.findByTestId("alias-glossary-create-form")).not.toBeNull();
  });

  it("renders honest empty, loading, and error states on '来自概念' tab without faking 0 (#318)", async () => {
    const user = userEvent.setup();
    // 空态（数据已返回且为 0 条时正常显示裸数字 0）
    const emptyView = renderWithAuth(
      <AliasGlossaryDrawer open onClose={vi.fn()} conceptAliases={[]} />,
      true,
    );
    await screen.findByTestId("alias-glossary-row");
    await user.click(
      within(screen.getByTestId("alias-glossary-tab-segmented")).getByText("来自概念 0"),
    );
    expect(await screen.findByTestId("alias-glossary-concepts-empty")).not.toBeNull();
    emptyView.unmount();
    flushDrawerMotion();
    cleanup();

    // 加载态：页签不以 0 冒充总数
    const loadingView = renderWithAuth(
      <AliasGlossaryDrawer open onClose={vi.fn()} conceptAliases={[]} conceptAliasesLoading />,
      true,
    );
    await screen.findByTestId("alias-glossary-row");
    const loadingSegmented = screen.getByTestId("alias-glossary-tab-segmented");
    expect(loadingSegmented.textContent).not.toContain("来自概念 0");
    await user.click(within(loadingSegmented).getByText("来自概念"));
    expect(await screen.findByTestId("alias-glossary-concepts-loading")).not.toBeNull();
    loadingView.unmount();
    flushDrawerMotion();
    cleanup();

    // 失败态：页签不以 0 冒充总数，且顶部刷新按钮与错误重试按钮都调用 onRefreshConcepts
    const onRefresh = vi.fn();
    renderWithAuth(
      <AliasGlossaryDrawer
        open
        onClose={vi.fn()}
        conceptAliases={[]}
        conceptAliasesError={new Error("概念列表加载失败")}
        onRefreshConcepts={onRefresh}
      />,
      true,
    );
    await screen.findByTestId("alias-glossary-row");
    const errorSegmented = screen.getByTestId("alias-glossary-tab-segmented");
    expect(errorSegmented.textContent).not.toContain("来自概念 0");
    await user.click(within(errorSegmented).getByText("来自概念"));
    const errorBox = await screen.findByTestId("alias-glossary-concepts-error");
    const glossaryCallsBefore = vi.mocked(apiClient.listAliasGlossary).mock.calls.length;
    await user.click(within(errorBox).getByRole("button"));
    await user.click(screen.getByTestId("btn-refresh-alias-glossary"));
    expect(onRefresh).toHaveBeenCalledTimes(2);
    expect(apiClient.listAliasGlossary).toHaveBeenCalledTimes(glossaryCallsBefore);
  });

  it("renders honest loading, error with retry, and true empty states", async () => {
    const renderDrawer = () =>
      render(
        <QueryClientProvider client={createInteractiveQueryClient()}>
          <AntApp>
            <ToastApiBinding />
            <AuthProvider>
              <AliasGlossaryDrawer open onClose={vi.fn()} />
            </AuthProvider>
          </AntApp>
        </QueryClientProvider>,
      );

    // 加载态：挂起请求（首拉即挂起）显示 Spin
    vi.mocked(apiClient.listAliasGlossary).mockImplementation(
      () => new Promise<AliasGlossaryResponse>(() => undefined),
    );
    const loading = renderDrawer();
    expect(await screen.findByTestId("alias-glossary-drawer")).not.toBeNull();
    expect(document.querySelector(".ant-spin-spinning")).not.toBeNull();
    loading.unmount();
    flushDrawerMotion();
    cleanup();

    // 失败态：就近重试，绝不伪装空态（惰性抛出：eager mockRejectedValue 会被在途请求去重吞掉）
    vi.mocked(apiClient.listAliasGlossary).mockImplementation(async () => {
      throw new (ApiClientError as new (s: number, c: string, m: string) => ApiClientError)(
        500,
        "INTERNAL_ERROR",
        "读取失败",
      );
    });
    const errored = renderDrawer();
    expect(await screen.findByTestId("alias-glossary-error")).not.toBeNull();
    errored.unmount();
    flushDrawerMotion();
    cleanup();

    // 真空态
    vi.mocked(apiClient.listAliasGlossary).mockResolvedValue({ items: [], ontology_version: 1 });
    renderDrawer();
    expect(await screen.findByTestId("alias-glossary-empty")).not.toBeNull();
    expect(screen.getByText("尚未登记别名词典")).not.toBeNull();
  });
});
