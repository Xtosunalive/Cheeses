// @vitest-environment happy-dom
import { McpPanel } from "@/features/settings/McpPanel";
import { SettingsLayout } from "@/features/settings/SettingsLayout";
import { apiClient } from "@/lib/api-client";
import { type SettingsPanel, parseHashRoute, serializeRoute } from "@/lib/router";
import { ToastApiBinding } from "@/lib/toast";
import type {
  AuditLogsResponse,
  CheckAnswerableResponse,
  McpConnectionInfoResponse,
  SecuritySettingsResponse,
} from "@cheeses/shared";
import { MCP_TOOL_NAMES } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInteractiveQueryClient, setupDomShims } from "./helpers/ui-test-utils";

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
    getConnectionInfo: vi.fn(),
    rotateToken: vi.fn(),
    checkAnswerable: vi.fn(),
    getSecuritySettings: vi.fn(),
    getAuditLogs: vi.fn(),
  },
}));

const PLAIN_TOKEN = "chs_live_secret_token_1234";
const ROTATED_TOKEN = "chs_live_secret_token_ffff";

const CONNECTION_INFO: McpConnectionInfoResponse = {
  token_masked: "chs_••••••••••••1234",
  stdio_config: {
    type: "stdio",
    command: "node",
    args: ["/tmp/fake-vault/apps/server/src/mcp-stdio.ts"],
    env: { CHEESES_MCP_BEARER_TOKEN: PLAIN_TOKEN },
  },
  http_config: {
    type: "streamable_http",
    url: "http://127.0.0.1:3100/mcp",
    headers: { Authorization: `Bearer ${PLAIN_TOKEN}` },
  },
  authorized_domains_count: 3,
  authorized_concepts_count: 42,
  tools: [...MCP_TOOL_NAMES],
};

const ROTATED_INFO: McpConnectionInfoResponse = {
  ...CONNECTION_INFO,
  token_masked: "chs_••••••••••••ffff",
  stdio_config: {
    ...CONNECTION_INFO.stdio_config,
    env: { CHEESES_MCP_BEARER_TOKEN: ROTATED_TOKEN },
  },
  http_config: {
    ...CONNECTION_INFO.http_config,
    headers: { Authorization: `Bearer ${ROTATED_TOKEN}` },
  },
};

const COVERED: CheckAnswerableResponse = {
  status: "covered",
  matched_concepts: [{ id: "c0000001-0000-4000-8000-000000000001", name: "Apache Kafka" }],
  missing_terms: [],
  suggestions: [],
};

const PARTIAL: CheckAnswerableResponse = {
  status: "partial",
  matched_concepts: [{ id: "c0000001-0000-4000-8000-000000000001", name: "Apache Kafka" }],
  missing_terms: ["零拷贝"],
  suggestions: ["先确认与「零拷贝」相关的概念已提炼并开放，再重新试测。"],
};

/** 双计数为 0 的真空态连接信息（tools 恒 7 项，契约形态不变）。 */
const EMPTY_SCOPE_INFO: McpConnectionInfoResponse = {
  ...CONNECTION_INFO,
  authorized_domains_count: 0,
  authorized_concepts_count: 0,
};

const UNCOVERED: CheckAnswerableResponse = {
  status: "uncovered",
  matched_concepts: [],
  missing_terms: ["量子纠缠"],
  suggestions: ["先在知识域中开放与「量子纠缠」相关的概念，再重新试测。"],
};

const SECURITY: SecuritySettingsResponse = {
  pii: {
    enabled_for_cloud: true,
    mode: "redact_and_restore",
    builtin_categories: { api_key: true, cn_id_card: true, cn_phone: true, email: true },
    custom_items: [],
    allowlist: [],
  },
  audit_retention_days: 90,
  mcp_token_masked: "chs_••••••••••••1234",
};

const AUDIT_LOGS: AuditLogsResponse = { items: [], total: 0, retention_days: 90 };

/** 从「运行日志」起步的侧栏挂载壳：点击菜单即真实切换面板。 */
function SidebarHarness() {
  const [panel, setPanel] = useState<SettingsPanel>("logs");
  return (
    <SettingsLayout
      panel={panel}
      onPanelChange={setPanel}
      onOpenZone={vi.fn()}
      onBackToZones={vi.fn()}
      onOpenDocument={vi.fn()}
    />
  );
}

function Harness({ children }: { children: React.ReactNode }) {
  return (
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>{children}</QueryClientProvider>
    </AntApp>
  );
}

/**
 * 在用例内安装剪贴板 mock（getter 形式，happy-dom 环境实证可靠），返回 writeText spy。
 * `rejects` 为 true 时模拟剪贴板权限拒绝，验证错误 Toast 降级分支。
 */
function installClipboardSpy(rejects = false): ReturnType<typeof vi.fn> {
  const writeText = rejects
    ? vi.fn().mockRejectedValue(new Error("clipboard permission denied"))
    : vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    get: () => ({ writeText }),
    configurable: true,
  });
  return writeText;
}

describe("SPEC settings → MCP panel (v1.0 M10 / ADR-053 / ADR-056 / 契约 07 §2.2)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getConnectionInfo).mockReset();
    vi.mocked(apiClient.getConnectionInfo).mockResolvedValue(CONNECTION_INFO);
    vi.mocked(apiClient.rotateToken).mockReset();
    vi.mocked(apiClient.rotateToken).mockResolvedValue(ROTATED_INFO);
    vi.mocked(apiClient.checkAnswerable).mockReset();
    vi.mocked(apiClient.checkAnswerable).mockResolvedValue(COVERED);
    vi.mocked(apiClient.getSecuritySettings).mockReset();
    vi.mocked(apiClient.getSecuritySettings).mockResolvedValue(SECURITY);
    vi.mocked(apiClient.getAuditLogs).mockReset();
    vi.mocked(apiClient.getAuditLogs).mockResolvedValue(AUDIT_LOGS);
  });

  afterEach(() => {
    cleanup();
  });

  it("renders overview counts, the 7 read-only tools with Chinese notes and the masked token", async () => {
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    const domains = await screen.findByTestId("mcp-domains-count");
    expect(domains.textContent).toContain("3");
    expect(screen.getByTestId("mcp-concepts-count").textContent).toContain("42");

    const toolItems = await screen.findAllByTestId("mcp-tool-item");
    expect(toolItems).toHaveLength(7);
    expect(toolItems[0]?.getAttribute("data-tool")).toBe("check_readiness");
    expect(toolItems[0]?.textContent).toContain("连接就绪探测");
    expect(toolItems[6]?.getAttribute("data-tool")).toBe("get_source_excerpt");
    expect(toolItems[6]?.textContent).toContain("原文片段");

    expect(screen.getByTestId("mcp-token-masked").textContent).toBe("chs_••••••••••••1234");
    expect(apiClient.getConnectionInfo).toHaveBeenCalledTimes(1);
  });

  it("renders the panel-level loading spinner without faking empty data while connection info is pending", async () => {
    vi.mocked(apiClient.getConnectionInfo).mockReset();
    vi.mocked(apiClient.getConnectionInfo).mockReturnValue(new Promise(() => {}));

    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    const card = screen.getByTestId("mcp-overview-card");
    expect(card.querySelector(".ant-spin")).not.toBeNull();
    // 加载态绝不伪装成空数据：工具清单与计数一律不渲染
    expect(screen.queryByTestId("mcp-tool-item")).toBeNull();
    expect(screen.queryByTestId("mcp-domains-count")).toBeNull();
    expect(screen.queryByTestId("mcp-empty-scope")).toBeNull();
  });

  it("renders the panel-level error state with a nearby retry that re-requests connection info", async () => {
    const ApiClientErrorCtor = (await import("@/lib/api-client")).ApiClientError;
    vi.mocked(apiClient.getConnectionInfo).mockRejectedValueOnce(
      new ApiClientErrorCtor(0, "NETWORK_ERROR", "无法连接本地服务，请确认服务正在运行后重试。"),
    );
    const user = userEvent.setup();
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    const errorState = await screen.findByTestId("mcp-connection-error");
    expect(errorState.textContent).toContain("无法连接本地服务");
    // 失败态绝不伪装成空数据
    expect(screen.queryByTestId("mcp-token-masked")).toBeNull();

    await user.click(screen.getByTestId("mcp-connection-error-retry"));
    expect(await screen.findByTestId("mcp-token-masked")).not.toBeNull();
    expect(apiClient.getConnectionInfo).toHaveBeenCalledTimes(2);
  });

  it("shows the true-empty scope hint with zone guidance when both authorized counts are zero", async () => {
    vi.mocked(apiClient.getConnectionInfo).mockResolvedValueOnce(EMPTY_SCOPE_INFO);
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    const hint = await screen.findByTestId("mcp-empty-scope");
    expect(hint.textContent).toContain("当前开放范围为空");
    expect(hint.textContent).toContain("知识域");
    // 真空态是「数据为零」而非「无数据」：计数 Statistic 与工具清单仍如实渲染
    expect(screen.getByTestId("mcp-domains-count").textContent).toContain("0");
    expect(screen.getAllByTestId("mcp-tool-item")).toHaveLength(7);
  });

  it("copies the plaintext token and both client configs with the embedded token to clipboard", async () => {
    const user = userEvent.setup();
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );
    await screen.findByTestId("mcp-token-masked");
    // 实证：剪贴板 mock 必须在渲染完成后、点击前安装（渲染期间会被环境覆盖）
    const writeText = installClipboardSpy();

    // 红线钉死：明文令牌只走剪贴板，绝不出现在 DOM（页面仅展示脱敏形态）
    expect(screen.queryByText(PLAIN_TOKEN)).toBeNull();
    expect(screen.queryByText(`Bearer ${PLAIN_TOKEN}`)).toBeNull();

    await user.click(screen.getByTestId("mcp-copy-token"));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]?.[0]).toBe(PLAIN_TOKEN);

    await user.click(screen.getByTestId("mcp-copy-config"));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    const copied = JSON.parse(String(writeText.mock.calls[1]?.[0])) as McpConnectionInfoResponse;
    expect(copied.stdio_config.env.CHEESES_MCP_BEARER_TOKEN).toBe(PLAIN_TOKEN);
    expect(copied.http_config.headers.Authorization).toBe(`Bearer ${PLAIN_TOKEN}`);
    expect(copied.stdio_config.type).toBe("stdio");
    expect(copied.http_config.type).toBe("streamable_http");
  });

  it("rotates the token via Popconfirm and refreshes the masked token and configs in place", async () => {
    const user = userEvent.setup();
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );
    await screen.findByTestId("mcp-token-masked");

    await user.click(screen.getByTestId("mcp-reset-token"));
    expect(await screen.findByText("确认重置本机令牌？")).not.toBeNull();
    expect(screen.getByText(/已复制的旧配置将立即失效/)).not.toBeNull();
    fireEvent.click(
      (await screen.findAllByRole("button", { name: /^重\s*置$/, hidden: true }))[0]!,
    );

    await waitFor(() => expect(apiClient.rotateToken).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("chs_••••••••••••ffff")).not.toBeNull();
    // 重置后的新明文同样绝不出现在 DOM
    expect(screen.queryByText(ROTATED_TOKEN)).toBeNull();

    const writeText = installClipboardSpy();
    await user.click(screen.getByTestId("mcp-copy-token"));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]?.[0]).toBe(ROTATED_TOKEN);
  });

  it("falls back to an error toast and never shows the success toast when the clipboard write fails", async () => {
    const user = userEvent.setup();
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );
    await screen.findByTestId("mcp-token-masked");
    const writeText = installClipboardSpy(true);

    await user.click(screen.getByTestId("mcp-copy-token"));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(document.body.textContent).toContain("复制失败，请检查浏览器剪贴板权限后重试。"),
    );
    expect(document.body.textContent).not.toContain("令牌明文已复制");
    // 失败分支下明文同样不出现在 DOM
    expect(screen.queryByText(PLAIN_TOKEN)).toBeNull();
  });

  it("runs the single-line answerability check and renders the covered state with matched concepts", async () => {
    const user = userEvent.setup();
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );
    await screen.findByTestId("mcp-token-masked");
    expect(screen.getByTestId("mcp-check-idle").textContent).toContain("输入问题后点击试测");

    const input = screen.getByRole("searchbox", { name: "可答性预检问题输入" });
    await user.type(input, "Kafka 的顺序写盘是什么？{enter}");
    await waitFor(() =>
      expect(apiClient.checkAnswerable).toHaveBeenCalledWith({
        question: "Kafka 的顺序写盘是什么？",
      }),
    );

    const status = await screen.findByTestId("mcp-check-status");
    expect(status.getAttribute("data-status")).toBe("covered");
    expect(status.textContent).toContain("已覆盖");
    expect(screen.getByTestId("mcp-check-matched").textContent).toContain("Apache Kafka");
    expect(screen.queryByTestId("mcp-check-missing")).toBeNull();
    expect(screen.queryByTestId("mcp-check-suggestions")).toBeNull();
  });

  it("renders the uncovered state with missing terms and suggestions, and the error state with retry", async () => {
    const ApiClientErrorCtor = (await import("@/lib/api-client")).ApiClientError;
    vi.mocked(apiClient.checkAnswerable)
      .mockResolvedValueOnce(UNCOVERED)
      .mockRejectedValueOnce(new ApiClientErrorCtor(500, "INTERNAL_ERROR", "预检失败，请重试。"))
      .mockResolvedValueOnce(COVERED);

    const user = userEvent.setup();
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );
    await screen.findByTestId("mcp-token-masked");

    const input = screen.getByRole("searchbox", { name: "可答性预检问题输入" });
    await user.type(input, "量子纠缠{enter}");
    const status = await screen.findByTestId("mcp-check-status");
    expect(status.getAttribute("data-status")).toBe("uncovered");
    expect(status.textContent).toContain("未覆盖");
    expect(screen.getByText("未命中任何开放概念")).not.toBeNull();
    expect(screen.getByTestId("mcp-check-missing").textContent).toContain("量子纠缠");
    expect(screen.getByTestId("mcp-check-suggestions").textContent).toContain("再重新试测");

    // 换一个新问题再次提交触发请求失败：就近「重试」按钮绝不伪装空数据
    await user.type(input, "为什么？{enter}");
    const errorState = await screen.findByTestId("mcp-check-error");
    expect(errorState.textContent).toContain("预检失败，请重试。");

    await user.click(screen.getByTestId("mcp-check-error-retry"));
    const recovered = await screen.findByTestId("mcp-check-status");
    expect(recovered.getAttribute("data-status")).toBe("covered");
  });

  it("renders the partial state with matched concepts, missing terms and suggestions together", async () => {
    vi.mocked(apiClient.checkAnswerable).mockResolvedValueOnce(PARTIAL);
    const user = userEvent.setup();
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );
    await screen.findByTestId("mcp-token-masked");

    const input = screen.getByRole("searchbox", { name: "可答性预检问题输入" });
    await user.type(input, "Kafka 的零拷贝{enter}");
    await waitFor(() =>
      expect(apiClient.checkAnswerable).toHaveBeenCalledWith({ question: "Kafka 的零拷贝" }),
    );

    const status = await screen.findByTestId("mcp-check-status");
    expect(status.getAttribute("data-status")).toBe("partial");
    expect(status.textContent).toContain("部分覆盖");
    // partial 三段齐渲染：命中概念 + 缺失词 + 补充建议（契约 07 §2.2 三态全量实证）
    expect(screen.getByTestId("mcp-check-matched").textContent).toContain("Apache Kafka");
    expect(screen.getByTestId("mcp-check-missing").textContent).toContain("零拷贝");
    expect(screen.getByTestId("mcp-check-suggestions").textContent).toContain("补充建议");
    expect(screen.getByTestId("mcp-check-suggestions").textContent).toContain("再重新试测");
  });

  it("keeps the MCP sidebar entry in order and switching panels mounts McpPanel via hash route", async () => {
    expect(parseHashRoute("#/settings/mcp")).toEqual({ view: "settings", panel: "mcp" });
    expect(serializeRoute({ view: "settings", panel: "mcp" })).toBe("#/settings/mcp");

    const user = userEvent.setup();
    render(
      <Harness>
        <SidebarHarness />
      </Harness>,
    );

    const mcpItem = await screen.findByTestId("settings-menu-mcp");
    expect(mcpItem.textContent).toBe("MCP");

    // 侧栏最终顺序：知识域 / 隐私保护 / 模型 / 语义编译 / MCP / 运行日志
    const menuKeys = ["zones", "privacy", "models", "ai-discovery", "mcp", "logs"];
    const menuTestIds = menuKeys.map((key) => screen.getByTestId(`settings-menu-${key}`));
    const labels = menuTestIds.map((node) => node.textContent);
    expect(labels).toEqual(["知识域", "隐私保护", "模型", "语义编译", "MCP", "运行日志"]);

    await user.click(mcpItem);
    expect(await screen.findByTestId("settings-mcp-panel")).not.toBeNull();
    expect(await screen.findByTestId("mcp-overview-card")).not.toBeNull();
    expect(screen.queryByTestId("audit-logs-panel")).toBeNull();
  });
});
