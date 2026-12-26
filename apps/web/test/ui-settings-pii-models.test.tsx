// @vitest-environment happy-dom
import { PrivacyPanel } from "@/features/settings/PrivacyPanel";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type { SecuritySettingsResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
    getSecuritySettings: vi.fn(),
    getAiStatus: vi.fn(),
    updatePiiSettings: vi.fn(),
    createPiiItem: vi.fn(),
    updatePiiItem: vi.fn(),
    deletePiiItem: vi.fn(),
  },
}));

const SECURITY: SecuritySettingsResponse = {
  pii: {
    enabled_for_cloud: true,
    mode: "redact_and_restore",
    builtin_categories: { api_key: true, cn_id_card: true, cn_phone: true, email: false },
    custom_items: [
      {
        id: "item-1",
        name: "真实姓名",
        match_type: "exact",
        pattern: "王小明",
        placeholder: "REDACTED_NAME",
        enabled: true,
      },
    ],
    allowlist: ["demo@example.com"],
  },
  audit_retention_days: 90,
  mcp_token_masked: "chs_••••••••••••8f2a",
};

function Harness({ children }: { children: React.ReactNode }) {
  return (
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>{children}</QueryClientProvider>
    </AntApp>
  );
}

describe("SPEC settings → 隐私保护 panel (ADR-051 / ADR-056 / ADR-064)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getSecuritySettings).mockReset();
    vi.mocked(apiClient.getSecuritySettings).mockResolvedValue(SECURITY);
    vi.mocked(apiClient.getAiStatus).mockReset();
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      models: [],
      last_run: null,
      pending_delta_docs_count: 0,
      chat_egress: "cloud_api",
    });
    vi.mocked(apiClient.updatePiiSettings).mockReset();
    vi.mocked(apiClient.updatePiiSettings).mockResolvedValue(SECURITY);
    vi.mocked(apiClient.createPiiItem).mockReset();
    vi.mocked(apiClient.updatePiiItem).mockReset();
    vi.mocked(apiClient.updatePiiItem).mockResolvedValue(SECURITY);
    vi.mocked(apiClient.deletePiiItem).mockReset();
    vi.mocked(apiClient.deletePiiItem).mockResolvedValue(SECURITY);
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("renders three flat cards in order with titles: master switch, protection items and allowlist", async () => {
    render(
      <Harness>
        <PrivacyPanel />
      </Harness>,
    );

    // 等安全配置就绪后再核对结构（加载态只有 Spin，尚无面板根节点）
    await screen.findByTestId("pii-master-switch");
    const panel = screen.getByTestId("settings-privacy-panel");

    // ADR-064 一卡一类、不再折叠：保护开关与处理方式 → 保护内容清单 → 组织目录派生词源（只读）→ 例外放行白名单
    expectSettingsPanelBlocks(panel, [
      ["pii-master-card", "保护开关与处理方式"],
      ["pii-items-card", "保护内容清单"],
      ["pii-org-readonly-card", "组织目录派生词源（只读）"],
      ["pii-allowlist-card", "例外放行白名单"],
    ]);
    expect(screen.queryByTestId("pii-advanced-collapse")).toBeNull();

    const masterCard = within(panel).getByTestId("pii-master-card");
    const itemsCard = within(panel).getByTestId("pii-items-card");
    const allowlistCard = within(panel).getByTestId("pii-allowlist-card");

    // 主开关与处置方式只归第一张卡
    expect(within(masterCard).getByTestId("pii-master-switch").getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(within(masterCard).getByTestId("pii-mode-radio-redact")).not.toBeNull();
    expect(within(masterCard).getByTestId("pii-mode-radio-skip")).not.toBeNull();

    // 内置 4 项勾选、自定义项与「新建」入口平铺在第二张卡（无需展开即可见）
    const itemsSection = within(itemsCard).getByTestId("pii-items-section");
    expect(within(itemsSection).getByTestId("pii-builtin-switch-api_key")).not.toBeNull();
    expect(within(itemsSection).getByTestId("pii-builtin-switch-cn_id_card")).not.toBeNull();
    expect(within(itemsSection).getByTestId("pii-builtin-switch-cn_phone")).not.toBeNull();
    expect(within(itemsSection).getByTestId("pii-builtin-switch-email")).not.toBeNull();
    const row = within(itemsSection).getByTestId("pii-item-row");
    expect(row.textContent).toContain("真实姓名");
    expect(row.textContent).toContain("精确词");
    expect(row.textContent).toContain("REDACTED_NAME");
    expect(within(itemsCard).getByTestId("btn-create-pii-item")).not.toBeNull();

    // 例外放行白名单（chips + 输入 + 添加）只归第三张卡
    const allowlistSection = within(allowlistCard).getByTestId("pii-allowlist-section");
    const chip = within(allowlistSection).getByTestId("pii-allowlist-chip");
    expect(chip.getAttribute("data-entry")).toBe("demo@example.com");
    expect(within(allowlistSection).getByTestId("pii-allowlist-input")).not.toBeNull();
    expect(within(allowlistSection).getByTestId("btn-add-allowlist")).not.toBeNull();

    // 三卡互不混装
    expect(within(itemsCard).queryByTestId("pii-master-switch")).toBeNull();
    expect(within(masterCard).queryByTestId("pii-items-section")).toBeNull();
    expect(within(allowlistCard).queryByTestId("pii-items-section")).toBeNull();
    expect(within(itemsCard).queryByTestId("pii-allowlist-section")).toBeNull();
  });

  it("posts partial updates from each card: master switch, builtin checkbox, allowlist add and remove", async () => {
    const user = userEvent.setup();
    render(
      <Harness>
        <PrivacyPanel />
      </Harness>,
    );
    const updateCalls = vi.mocked(apiClient.updatePiiSettings).mock.calls;

    // 第一张卡：总开关
    await user.click(await screen.findByTestId("pii-master-switch"));
    await waitFor(() => expect(apiClient.updatePiiSettings).toHaveBeenCalledTimes(1));
    expect(updateCalls[0]?.[0]).toEqual({ enabled_for_cloud: false });

    // 第二张卡：内置保护类型勾选（清单卡自带的写通道）
    await user.click(screen.getByTestId("pii-builtin-switch-email"));
    await waitFor(() => expect(apiClient.updatePiiSettings).toHaveBeenCalledTimes(2));
    expect(updateCalls[1]?.[0]).toEqual({ builtin_categories: { email: true } });

    // 第三张卡：白名单添加与移除（白名单卡自带的写通道）
    const input = screen.getByTestId("pii-allowlist-input");
    await user.type(input, "张三");
    await user.click(screen.getByTestId("btn-add-allowlist"));
    await waitFor(() => expect(apiClient.updatePiiSettings).toHaveBeenCalledTimes(3));
    expect(updateCalls[2]?.[0]).toEqual({ allowlist_add: ["张三"] });

    const chip = screen.getByTestId("pii-allowlist-chip");
    const close = chip.querySelector(".ant-tag-close-icon") as HTMLElement;
    await user.click(close);
    await waitFor(() => expect(apiClient.updatePiiSettings).toHaveBeenCalledTimes(4));
    expect(updateCalls[3]?.[0]).toEqual({ allowlist_remove: ["demo@example.com"] });
  });

  it("creates a personal PII item through the modal form and surfaces 422 errors inline", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.createPiiItem).mockRejectedValueOnce(
      new (await import("@/lib/api-client")).ApiClientError(
        422,
        "VALIDATION_ERROR",
        "匹配内容不是合法的正则表达式",
      ),
    );

    render(
      <Harness>
        <PrivacyPanel />
      </Harness>,
    );

    await screen.findByTestId("pii-master-switch");
    await user.click(screen.getByTestId("btn-create-pii-item"));
    const form = await screen.findByTestId("pii-item-form");
    expect(form).not.toBeNull();

    await user.type(screen.getByTestId("pii-item-name-input"), "公司代号");
    await user.click(screen.getByTestId("pii-item-match-type-select"));
    await user.click(await screen.findByText("正则"));
    await user.type(screen.getByTestId("pii-item-pattern-input"), "((");
    await user.type(screen.getByTestId("pii-item-placeholder-input"), "REDACTED_CORP");

    await user.click(screen.getByTestId("btn-save-pii-item"));
    const error = await screen.findByTestId("pii-item-form-error");
    expect(error.textContent).toContain("不是合法的正则表达式");

    vi.mocked(apiClient.createPiiItem).mockResolvedValueOnce(SECURITY);
    await user.click(screen.getByTestId("btn-save-pii-item"));
    await waitFor(() => {
      const calls = vi.mocked(apiClient.createPiiItem).mock.calls;
      expect(calls.length).toBe(2);
      expect(calls[1]?.[0]).toMatchObject({
        name: "公司代号",
        match_type: "regex",
        placeholder: "REDACTED_CORP",
      });
    });
  });

  it("deletes a personal item behind Popconfirm", async () => {
    const user = userEvent.setup();
    render(
      <Harness>
        <PrivacyPanel />
      </Harness>,
    );

    await screen.findByTestId("pii-master-switch");
    await screen.findByTestId("pii-item-row");
    await user.click(screen.getByTestId("pii-item-menu"));
    fireEvent.click(await screen.findByText("删除"));
    expect(await screen.findByText("确认删除该个人信息项？")).not.toBeNull();
    fireEvent.click((await screen.findAllByRole("button", { name: /^删\s*除$/ }))[0]!);
    await waitFor(() => expect(apiClient.deletePiiItem).toHaveBeenCalledWith({ id: "item-1" }));
  });

  it("hides cloud processing mode radio group structurally when all configured slots are local_loopback", async () => {
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      models: [],
      last_run: null,
      pending_delta_docs_count: 0,
      chat_egress: "local_loopback",
      embedding_egress: "local_loopback",
    });
    render(
      <Harness>
        <PrivacyPanel />
      </Harness>,
    );
    await screen.findByTestId("pii-master-switch");
    expect(await screen.findByTestId("pii-loopback-hint")).not.toBeNull();
    expect(screen.queryByTestId("pii-mode-radio-group")).toBeNull();
  });

  it("shows cloud processing mode radio group when any configured slot is cloud_api (multi-slot egress union)", async () => {
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      models: [],
      last_run: null,
      pending_delta_docs_count: 0,
      chat_egress: "local_loopback",
      embedding_egress: "cloud_api",
    });
    render(
      <Harness>
        <PrivacyPanel />
      </Harness>,
    );
    await screen.findByTestId("pii-master-switch");
    expect(await screen.findByTestId("pii-mode-radio-group")).not.toBeNull();
    expect(screen.queryByTestId("pii-loopback-hint")).toBeNull();
  });
});
