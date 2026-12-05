// @vitest-environment happy-dom
import { McpPanel } from "@/features/settings/McpPanel";
import { SettingsLayout } from "@/features/settings/SettingsLayout";
import { apiClient } from "@/lib/api-client";
import { type SettingsPanel, parseHashRoute, serializeRoute } from "@/lib/router";
import { ToastApiBinding } from "@/lib/toast";
import type {
  AuditLogsResponse,
  GetAccessPolicyResponse,
  ListDomainsResponse,
  McpConnectionInfoResponse,
  SecuritySettingsResponse,
} from "@cheeses/shared";
import { MCP_TOOL_NAMES } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createInteractiveQueryClient,
  expectSettingsPanelBlocks,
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
    getConnectionInfo: vi.fn(),
    rotateToken: vi.fn(),
    checkAnswerable: vi.fn(),
    getSecuritySettings: vi.fn(),
    getAuditLogs: vi.fn(),
    listDomains: vi.fn(),
    getAccessPolicy: vi.fn(),
    updateAccessPolicy: vi.fn(),
  },
}));

const PLAIN_TOKEN = "chs_live_secret_token_1234";
const ROTATED_TOKEN = "chs_live_secret_token_ffff";

const DEFAULT_DOMAIN_ID = "d0000001-0000-4000-8000-000000000001";
const ENGINEERING_DOMAIN_ID = "d0000002-0000-4000-8000-000000000002";
const INTERVIEW_DOMAIN_ID = "d0000003-0000-4000-8000-000000000003";

const DOMAINS: ListDomainsResponse = {
  domains: [
    {
      id: DEFAULT_DOMAIN_ID,
      name: "默认知识域",
      color: "sky",
      match_tags: [],
      linked_doc_ids: [],
      linked_dir_prefixes: [],
    },
    {
      id: ENGINEERING_DOMAIN_ID,
      name: "工程笔记",
      color: "violet",
      match_tags: ["架构"],
      linked_doc_ids: [],
      linked_dir_prefixes: [],
    },
    {
      id: INTERVIEW_DOMAIN_ID,
      name: "面试",
      color: "amber",
      match_tags: [],
      linked_doc_ids: [],
      linked_dir_prefixes: [],
    },
  ],
  ontology_version: 2,
};

/** v1.3 生效态策略夹具：默认仅「工程笔记」对 MCP 开放（ADR-073 Fail-Closed）。 */
function accessPolicyResponse(allowedDomainIds: string[] = [ENGINEERING_DOMAIN_ID]) {
  const response: GetAccessPolicyResponse = {
    access_policy: {
      ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
      mcp_exposure: { allowed_domain_ids: [...allowedDomainIds] },
    },
    migrated_from_legacy: false,
    ontology_version: 2,
  };
  return response;
}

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
  authorized_domains_count: 1,
  authorized_concepts_count: 7,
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

/** 勾选「面试」域后服务端重算的连接信息（实时计数 2 域 / 42 概念）。 */
const CONNECTION_INFO_AFTER_CHECK: McpConnectionInfoResponse = {
  ...CONNECTION_INFO,
  authorized_domains_count: 2,
  authorized_concepts_count: 42,
};

/** 取消全部开放域后的连接信息（实时计数归零）。 */
const CONNECTION_INFO_AFTER_UNCHECK: McpConnectionInfoResponse = {
  ...CONNECTION_INFO,
  authorized_domains_count: 0,
  authorized_concepts_count: 0,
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

describe("SPEC settings → MCP panel (v1.0 M10 / v1.3 ADR-073 / ADR-053 / ADR-064 / 契约 07 §2.2)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getConnectionInfo).mockReset();
    vi.mocked(apiClient.getConnectionInfo).mockResolvedValue(CONNECTION_INFO);
    vi.mocked(apiClient.rotateToken).mockReset();
    vi.mocked(apiClient.rotateToken).mockResolvedValue(ROTATED_INFO);
    vi.mocked(apiClient.getSecuritySettings).mockReset();
    vi.mocked(apiClient.getSecuritySettings).mockResolvedValue(SECURITY);
    vi.mocked(apiClient.getAuditLogs).mockReset();
    vi.mocked(apiClient.getAuditLogs).mockResolvedValue(AUDIT_LOGS);
    vi.mocked(apiClient.listDomains).mockReset();
    vi.mocked(apiClient.listDomains).mockResolvedValue(DOMAINS);
    vi.mocked(apiClient.getAccessPolicy).mockReset();
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue(accessPolicyResponse());
    vi.mocked(apiClient.updateAccessPolicy).mockReset();
    vi.mocked(apiClient.updateAccessPolicy).mockImplementation(async (payload) => {
      const merged = accessPolicyResponse(
        payload.mcp_exposure?.allowed_domain_ids ??
          accessPolicyResponse().access_policy.mcp_exposure.allowed_domain_ids,
      );
      return { access_policy: merged.access_policy, ontology_version: 3 };
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("renders the four ADR-064 cards in order with titles: checkbox scope checklist, token, check and tools", async () => {
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    const panel = screen.getByTestId("settings-mcp-panel");
    // 等连接信息与开放范围清单就绪后再核对结构（加载态同样是单卡面板）
    await within(panel).findByTestId(`mcp-domain-checkbox-${INTERVIEW_DOMAIN_ID}`);
    // 一卡一类（ADR-066 卡序：主视线优先，说明型靠后折叠）：开放范围 → 访问令牌与配置 → 命中测试 → 只读工具
    expectSettingsPanelBlocks(panel, [
      ["mcp-scope-card", "开放范围"],
      ["mcp-token-card", "访问令牌与配置"],
      ["mcp-check-card", "命中测试"],
      ["mcp-tools-card", "只读工具"],
    ]);
  });

  it("lists custom domains as a Checkbox multi-select checklist (never Switch) with live counts", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getConnectionInfo)
      .mockResolvedValueOnce(CONNECTION_INFO)
      .mockResolvedValue(CONNECTION_INFO_AFTER_CHECK);
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    // 先等清单就绪再取卡片：加载占位卡会被真实「开放范围」卡整树替换，直接等卡片会拿到游离节点
    await screen.findByTestId(`mcp-domain-checkbox-${INTERVIEW_DOMAIN_ID}`);
    const scopeCard = screen.getByTestId("mcp-scope-card");

    // ADR-065 控件语义防回潮：多选清单必须 Checkbox，绝不允许 Switch 回潮
    const checkboxes = within(scopeCard).getAllByRole("checkbox");
    expect(checkboxes).toHaveLength(2);
    expect(within(scopeCard).queryByRole("switch")).toBeNull();
    // 默认域绝不出现在开放范围清单
    expect(scopeCard.textContent).toContain("工程笔记");
    expect(scopeCard.textContent).toContain("面试");
    expect(screen.queryByTestId(`mcp-domain-checkbox-${DEFAULT_DOMAIN_ID}`)).toBeNull();

    // 初始回显：仅「工程笔记」开放，计数 1 域 / 7 概念
    expect(
      (
        within(scopeCard).getByTestId(
          `mcp-domain-checkbox-${ENGINEERING_DOMAIN_ID}`,
        ) as HTMLInputElement
      ).checked,
    ).toBe(true);
    expect(
      (
        within(scopeCard).getByTestId(
          `mcp-domain-checkbox-${INTERVIEW_DOMAIN_ID}`,
        ) as HTMLInputElement
      ).checked,
    ).toBe(false);
    expect(within(scopeCard).getByTestId("mcp-domains-count").textContent).toContain("1");
    expect(within(scopeCard).getByTestId("mcp-concepts-count").textContent).toContain("7");

    // 勾选即刻 PATCH 保存并刷新实时计数（开放已确认概念 42 个）
    await user.click(within(scopeCard).getByTestId(`mcp-domain-checkbox-${INTERVIEW_DOMAIN_ID}`));
    await waitFor(() => expect(apiClient.updateAccessPolicy).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.updateAccessPolicy).mock.calls[0]?.[0]).toEqual({
      mcp_exposure: { allowed_domain_ids: [ENGINEERING_DOMAIN_ID, INTERVIEW_DOMAIN_ID] },
    });
    await waitFor(() =>
      expect(within(scopeCard).getByTestId("mcp-concepts-count").textContent).toContain("42"),
    );
    expect(within(scopeCard).getByTestId("mcp-domains-count").textContent).toContain("2");
  });

  it("unchecking a domain PATCHes the remaining allowlist and refreshes counts to zero", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getConnectionInfo)
      .mockResolvedValueOnce(CONNECTION_INFO)
      .mockResolvedValue(CONNECTION_INFO_AFTER_UNCHECK);
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    // 先等清单就绪再取卡片（同上：加载占位卡会被整树替换）
    const engineeringBox = await screen.findByTestId(
      `mcp-domain-checkbox-${ENGINEERING_DOMAIN_ID}`,
    );
    expect((engineeringBox as HTMLInputElement).checked).toBe(true);
    const scopeCard = screen.getByTestId("mcp-scope-card");

    await user.click(engineeringBox);
    await waitFor(() => expect(apiClient.updateAccessPolicy).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.updateAccessPolicy).mock.calls[0]?.[0]).toEqual({
      mcp_exposure: { allowed_domain_ids: [] },
    });
    await waitFor(() =>
      expect(within(scopeCard).getByTestId("mcp-domains-count").textContent).toContain("0"),
    );
    expect(within(scopeCard).getByTestId("mcp-concepts-count").textContent).toContain("0");
  });

  it("renders the panel-level loading spinner without faking empty data while connection info is pending", async () => {
    vi.mocked(apiClient.getConnectionInfo).mockReset();
    vi.mocked(apiClient.getConnectionInfo).mockReturnValue(new Promise(() => {}));

    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    const panel = screen.getByTestId("settings-mcp-panel");
    // 加载态：单卡承载 Spin，不设卡名，其余三卡不渲染
    expectSettingsPanelBlocks(panel, [["mcp-scope-card", ""]]);
    const card = within(panel).getByTestId("mcp-scope-card");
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

  it("shows an honest empty state guiding to zone creation when no custom domains exist", async () => {
    vi.mocked(apiClient.listDomains).mockResolvedValue({
      domains: [DOMAINS.domains[0]!],
      ontology_version: 2,
    });
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    const hint = await screen.findByTestId("mcp-empty-scope");
    expect(hint.textContent).toContain("尚无自定义知识域");
    const link = within(hint).getByRole("link", { name: "前往知识域新建" });
    expect(link.getAttribute("href")).toBe("#/settings/zones");
    // 空态不渲染假清单
    expect(screen.queryByTestId("mcp-domain-checklist")).toBeNull();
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
    expect(await screen.findByTestId("mcp-scope-card")).not.toBeNull();
    expect(screen.queryByTestId("audit-logs-panel")).toBeNull();
  });
});
