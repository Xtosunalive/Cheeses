// @vitest-environment happy-dom
import { PiiPanel } from "@/features/settings/PiiPanel";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type { SecuritySettingsResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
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
    getSecuritySettings: vi.fn(),
    updatePiiSettings: vi.fn(),
    createPiiItem: vi.fn(),
    updatePiiItem: vi.fn(),
    deletePiiItem: vi.fn(),
    updateAuditRetention: vi.fn(),
    getAiStatus: vi.fn(),
    testAiModel: vi.fn(),
    getAuditLogs: vi.fn(),
    scanLibrary: vi.fn(),
    rebuildIndex: vi.fn(),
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

describe("SPEC settings → 敏感信息保护（PII）panel (ADR-051 / 契约 07 §1.2)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getSecuritySettings).mockReset();
    vi.mocked(apiClient.getSecuritySettings).mockResolvedValue(SECURITY);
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

  it("renders master switch, dual-mode radios, builtin switches, personal item row and allowlist chip (QA selector alignment)", async () => {
    render(
      <Harness>
        <PiiPanel />
      </Harness>,
    );

    const master = await screen.findByTestId("pii-master-switch");
    expect(master.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("pii-mode-radio-redact")).not.toBeNull();
    expect(screen.getByTestId("pii-mode-radio-skip")).not.toBeNull();
    // 4 项内置各自开关
    expect(screen.getByTestId("pii-builtin-switch-api_key")).not.toBeNull();
    expect(screen.getByTestId("pii-builtin-switch-cn_id_card")).not.toBeNull();
    expect(screen.getByTestId("pii-builtin-switch-cn_phone")).not.toBeNull();
    expect(screen.getByTestId("pii-builtin-switch-email")).not.toBeNull();
    // 个人项行：名称｜匹配类型/占位符｜开关
    const row = screen.getByTestId("pii-item-row");
    expect(row.textContent).toContain("真实姓名");
    expect(row.textContent).toContain("精确词");
    expect(row.textContent).toContain("REDACTED_NAME");
    // 误报白名单 chips
    const chip = screen.getByTestId("pii-allowlist-chip");
    expect(chip.getAttribute("data-entry")).toBe("demo@example.com");
    expect(screen.getByTestId("pii-allowlist-input")).not.toBeNull();
    expect(screen.getByTestId("btn-add-allowlist")).not.toBeNull();
  });

  it("posts partial updates on master switch and adds/removes allowlist entries", async () => {
    const user = userEvent.setup();
    render(
      <Harness>
        <PiiPanel />
      </Harness>,
    );

    await user.click(await screen.findByTestId("pii-master-switch"));
    await waitFor(() => expect(apiClient.updatePiiSettings).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.updatePiiSettings).mock.calls[0]?.[0]).toEqual({
      enabled_for_cloud: false,
    });

    const input = screen.getByTestId("pii-allowlist-input");
    await user.type(input, "张三");
    await user.click(screen.getByTestId("btn-add-allowlist"));
    await waitFor(() => expect(apiClient.updatePiiSettings).toHaveBeenCalledTimes(2));
    expect(vi.mocked(apiClient.updatePiiSettings).mock.calls[1]?.[0]).toEqual({
      allowlist_add: ["张三"],
    });

    // chip 关闭按钮移除白名单
    const chip = screen.getByTestId("pii-allowlist-chip");
    const close = chip.querySelector(".ant-tag-close-icon") as HTMLElement;
    await user.click(close);
    await waitFor(() => expect(apiClient.updatePiiSettings).toHaveBeenCalledTimes(3));
    expect(vi.mocked(apiClient.updatePiiSettings).mock.calls[2]?.[0]).toEqual({
      allowlist_remove: ["demo@example.com"],
    });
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
        <PiiPanel />
      </Harness>,
    );

    await user.click(await screen.findByTestId("btn-create-pii-item"));
    const form = await screen.findByTestId("pii-item-form");
    expect(form).not.toBeNull();

    await user.type(screen.getByTestId("pii-item-name-input"), "公司代号");
    await user.click(screen.getByTestId("pii-item-match-type-select"));
    // Select 下拉选项（精确词 / 正则）
    await user.click(await screen.findByText("正则"));
    await user.type(screen.getByTestId("pii-item-pattern-input"), "((");
    await user.type(screen.getByTestId("pii-item-placeholder-input"), "REDACTED_CORP");

    await user.click(screen.getByTestId("btn-save-pii-item"));
    const error = await screen.findByTestId("pii-item-form-error");
    expect(error.textContent).toContain("不是合法的正则表达式");
    // 422 后弹窗保持打开，允许修正
    expect(screen.getByTestId("pii-item-form")).not.toBeNull();

    // 修正后保存成功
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
        <PiiPanel />
      </Harness>,
    );

    await screen.findByTestId("pii-item-row");
    await user.click(screen.getByTestId("pii-item-menu"));
    // happy-dom 弹层动画不派发 transitionend，弹层内节点用 fireEvent 直点
    fireEvent.click(await screen.findByText("删除"));
    expect(await screen.findByText("确认删除该个人信息项？")).not.toBeNull();
    // AntD Button 两字自动插空格（「删 除」），用锚定正则匹配可访问名
    fireEvent.click((await screen.findAllByRole("button", { name: /^删\s*除$/ }))[0]!);
    await waitFor(() => expect(apiClient.deletePiiItem).toHaveBeenCalledWith({ id: "item-1" }));
  });
});
