// @vitest-environment happy-dom
import { PrivacyPanel } from "@/features/settings/PrivacyPanel";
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

describe("SPEC settings → 隐私保护 panel (ADR-051 / ADR-056)", () => {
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

  it("renders unified parent-child card with collapsed scope/allowlist section, builtin checkboxes and custom item row", async () => {
    const user = userEvent.setup();
    render(
      <Harness>
        <PrivacyPanel />
      </Harness>,
    );

    const master = await screen.findByTestId("pii-master-switch");
    expect(master.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("pii-mode-radio-redact")).not.toBeNull();
    expect(screen.getByTestId("pii-mode-radio-skip")).not.toBeNull();

    // 默认折叠：展开折叠区后可见内置 4 项勾选、自定义项与例外放行白名单
    await user.click(screen.getByText("保护内容清单与例外放行白名单"));

    expect(await screen.findByTestId("pii-builtin-checkbox-api_key")).not.toBeNull();
    expect(screen.getByTestId("pii-builtin-checkbox-cn_id_card")).not.toBeNull();
    expect(screen.getByTestId("pii-builtin-checkbox-cn_phone")).not.toBeNull();
    expect(screen.getByTestId("pii-builtin-checkbox-email")).not.toBeNull();

    const row = screen.getByTestId("pii-item-row");
    expect(row.textContent).toContain("真实姓名");
    expect(row.textContent).toContain("精确词");
    expect(row.textContent).toContain("REDACTED_NAME");

    expect(screen.getByText("例外放行白名单")).not.toBeNull();
    const chip = screen.getByTestId("pii-allowlist-chip");
    expect(chip.getAttribute("data-entry")).toBe("demo@example.com");
  });

  it("posts partial updates on master switch, builtin checkbox, and allowlist entries", async () => {
    const user = userEvent.setup();
    render(
      <Harness>
        <PrivacyPanel />
      </Harness>,
    );

    await user.click(await screen.findByTestId("pii-master-switch"));
    await waitFor(() => expect(apiClient.updatePiiSettings).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.updatePiiSettings).mock.calls[0]?.[0]).toEqual({
      enabled_for_cloud: false,
    });

    await user.click(screen.getByText("保护内容清单与例外放行白名单"));
    const input = await screen.findByTestId("pii-allowlist-input");
    await user.type(input, "张三");
    await user.click(screen.getByTestId("btn-add-allowlist"));
    await waitFor(() => expect(apiClient.updatePiiSettings).toHaveBeenCalledTimes(2));
    expect(vi.mocked(apiClient.updatePiiSettings).mock.calls[1]?.[0]).toEqual({
      allowlist_add: ["张三"],
    });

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
        <PrivacyPanel />
      </Harness>,
    );

    await screen.findByTestId("pii-master-switch");
    await user.click(screen.getByText("保护内容清单与例外放行白名单"));
    await user.click(await screen.findByTestId("btn-create-pii-item"));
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
    await user.click(screen.getByText("保护内容清单与例外放行白名单"));
    await screen.findByTestId("pii-item-row");
    await user.click(screen.getByTestId("pii-item-menu"));
    fireEvent.click(await screen.findByText("删除"));
    expect(await screen.findByText("确认删除该个人信息项？")).not.toBeNull();
    fireEvent.click((await screen.findAllByRole("button", { name: /^删\s*除$/ }))[0]!);
    await waitFor(() => expect(apiClient.deletePiiItem).toHaveBeenCalledWith({ id: "item-1" }));
  });
});
