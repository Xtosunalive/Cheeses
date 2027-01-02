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
  McpTokenCreatedResponse,
  McpTokenListResponse,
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
    getConnectionInfo: vi.fn(),
    listTokens: vi.fn(),
    createToken: vi.fn(),
    revokeToken: vi.fn(),
    checkAnswerable: vi.fn(),
    getSecuritySettings: vi.fn(),
    getAiStatus: vi.fn(),
    getAuditLogs: vi.fn(),
    listDomains: vi.fn(),
    getAccessPolicy: vi.fn(),
    updateAccessPolicy: vi.fn(),
    getDocumentsTree: vi.fn(),
    getSettings: vi.fn(),
  },
}));

const PLAIN_TOKEN = "chs_live_secret_token_1234";
const NEW_TOKEN_ID = "tok-new-1";
const NEW_PLAIN_TOKEN = "chs_live_new_plain_token_zzzz";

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
      mcp_exposure: { allowed_domain_ids: [...allowedDomainIds] },
      passage_exposure: { enabled: false, allowed_dir_prefixes: [] },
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

/** v2.0 M18 多命名令牌脱敏元数据夹具（绝无明文字段）。 */
const TOKENS_ACTIVE_ID = "tok-active-1";
const TOKENS_REVOKED_ID = "tok-revoked-1";
const TOKENS: McpTokenListResponse = {
  tokens: [
    {
      token_id: TOKENS_ACTIVE_ID,
      name: "Claude Desktop",
      scoped_domain_ids: [ENGINEERING_DOMAIN_ID],
      status: "active",
      created_at: "2026-12-01T10:00:00Z",
      last_used_at: null,
    },
    {
      token_id: TOKENS_REVOKED_ID,
      name: "旧脚本",
      scoped_domain_ids: [INTERVIEW_DOMAIN_ID],
      status: "revoked",
      created_at: "2026-11-01T09:00:00Z",
      last_used_at: "2026-11-02T09:30:00Z",
    },
  ],
};

const CREATE_RESPONSE: McpTokenCreatedResponse = {
  token: NEW_PLAIN_TOKEN,
  info: {
    token_id: NEW_TOKEN_ID,
    name: "新客户端",
    scoped_domain_ids: [INTERVIEW_DOMAIN_ID],
    status: "active",
    created_at: "2026-12-08T10:00:00Z",
    last_used_at: null,
  },
  stdio_config: {
    type: "stdio",
    command: "node",
    args: ["/tmp/fake-vault/apps/server/src/mcp-stdio.ts"],
    env: { CHEESES_MCP_BEARER_TOKEN: NEW_PLAIN_TOKEN },
  },
  http_config: {
    type: "streamable_http",
    url: "http://127.0.0.1:3100/mcp",
    headers: { Authorization: `Bearer ${NEW_PLAIN_TOKEN}` },
  },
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
  return <SettingsLayout panel={panel} onPanelChange={setPanel} />;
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

describe("SPEC settings → MCP panel (v1.0 M10 / v1.3 ADR-073 / v2.0 M18 ADR-094 / 契约 07 §2.2 §4.2)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getConnectionInfo).mockReset();
    vi.mocked(apiClient.getConnectionInfo).mockResolvedValue(CONNECTION_INFO);
    vi.mocked(apiClient.listTokens).mockReset();
    vi.mocked(apiClient.listTokens).mockResolvedValue(TOKENS);
    vi.mocked(apiClient.createToken).mockReset();
    vi.mocked(apiClient.createToken).mockResolvedValue(CREATE_RESPONSE);
    vi.mocked(apiClient.revokeToken).mockReset();
    vi.mocked(apiClient.revokeToken).mockResolvedValue({ revoked: true });
    vi.mocked(apiClient.getSecuritySettings).mockReset();
    vi.mocked(apiClient.getSecuritySettings).mockResolvedValue(SECURITY);
    vi.mocked(apiClient.getAiStatus).mockReset();
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      models: [],
      last_run: null,
      pending_delta_docs_count: 0,
      chat_egress: "cloud_api",
      embedding_egress: "cloud_api",
    });
    vi.mocked(apiClient.getAuditLogs).mockReset();
    vi.mocked(apiClient.getAuditLogs).mockResolvedValue(AUDIT_LOGS);
    vi.mocked(apiClient.listDomains).mockReset();
    vi.mocked(apiClient.listDomains).mockResolvedValue(DOMAINS);
    vi.mocked(apiClient.getAccessPolicy).mockReset();
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue(accessPolicyResponse());
    vi.mocked(apiClient.getDocumentsTree).mockReset();
    vi.mocked(apiClient.getDocumentsTree).mockResolvedValue({
      tree: [],
      items: [],
      total: 0,
      drifted_count: 0,
    });
    vi.mocked(apiClient.getSettings).mockReset();
    vi.mocked(apiClient.getSettings).mockResolvedValue({
      ontology_version: 2,
      ignore_paths: [],
      watcher_enabled: true,
    });
    vi.mocked(apiClient.updateAccessPolicy).mockReset();
    vi.mocked(apiClient.updateAccessPolicy).mockImplementation(async (payload) => {
      const merged = accessPolicyResponse(
        payload.mcp_exposure?.allowed_domain_ids ??
          accessPolicyResponse().access_policy.mcp_exposure.allowed_domain_ids,
      );
      return { access_policy: merged.access_policy, ontology_version: 3 };
    });
  });

  it("summarizes privacy handling and global excluded paths in MCP safety scope", async () => {
    vi.mocked(apiClient.getSettings).mockResolvedValue({
      ontology_version: 2,
      ignore_paths: [
        { source_root: "default", path_prefix: "private" },
        { source_root: "research", path_prefix: "private" },
      ],
      watcher_enabled: true,
    });
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    expect(await screen.findByTestId("mcp-safety-scope-card")).not.toBeNull();
    expect(screen.getByTestId("mcp-scope-excluded-count").textContent).toBe("2");
    expect(screen.getByTestId("mcp-scope-excluded-default-private").textContent).toBe(
      "主库 · private",
    );
    expect(screen.getByTestId("mcp-scope-excluded-research-private").textContent).toBe(
      "来源 research · private",
    );
    expect(screen.getByText("个人信息保护已开启")).not.toBeNull();
    expect(screen.getByText("云端发送：自动隐藏后还原")).not.toBeNull();
  });

  it("keeps safety scope loading and error states distinct from protection off", async () => {
    vi.mocked(apiClient.getSettings).mockReturnValue(new Promise(() => {}));
    vi.mocked(apiClient.getSecuritySettings).mockReturnValue(new Promise(() => {}));
    vi.mocked(apiClient.getAiStatus).mockReturnValue(new Promise(() => {}));
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    const card = await screen.findByTestId("mcp-safety-scope-card");
    expect(card.querySelector(".ant-spin")).not.toBeNull();
    expect(screen.queryByText("个人信息保护未开启")).toBeNull();

    cleanup();
    vi.mocked(apiClient.getSettings).mockResolvedValue({
      ontology_version: 2,
      ignore_paths: [],
      watcher_enabled: true,
    });
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      models: [],
      last_run: null,
      pending_delta_docs_count: 0,
      chat_egress: "cloud_api",
      embedding_egress: "cloud_api",
    });
    vi.mocked(apiClient.getSecuritySettings).mockRejectedValue(new Error("安全设置读取失败"));
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    expect(await screen.findByTestId("mcp-safety-scope-error")).not.toBeNull();
    expect(screen.queryByText("个人信息保护未开启")).toBeNull();
  });

  it("shows local model processing without implying a cloud protection decision", async () => {
    vi.mocked(apiClient.getAiStatus).mockResolvedValue({
      models: [],
      last_run: null,
      pending_delta_docs_count: 0,
      chat_egress: "local_loopback",
      embedding_egress: "local_loopback",
    });
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    const processing = await screen.findByTestId("mcp-safety-processing");
    expect(processing.textContent).toBe("模型处理：本机");
    expect(screen.getByText("云端处理未启用")).not.toBeNull();
    expect(screen.queryByText("个人信息保护未开启")).toBeNull();
  });

  afterEach(() => {
    cleanup();
  });

  it("groups cards into quick-start and advanced tabs", async () => {
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    // 等连接信息与开放范围清单就绪后再核对结构（加载态同样是单卡面板）
    await screen.findByRole("tab", { name: "快速接入" });
    const panel = screen.getByTestId("settings-mcp-panel");
    await within(panel).findByTestId(`mcp-domain-checkbox-${INTERVIEW_DOMAIN_ID}`);
    const tabs = Array.from(panel.querySelectorAll('[role="tab"]'));
    expect(tabs.map((tab) => tab.textContent)).toEqual(["快速接入", "高级与运行"]);
    expect(within(panel).getByTestId("mcp-3step-guide")).not.toBeNull();
    expect(within(panel).getByTestId("mcp-scope-card")).not.toBeNull();
    expect(within(panel).getByTestId("mcp-safety-scope-card")).not.toBeNull();
    expect(within(panel).getByTestId("mcp-passage-exposure-card")).not.toBeNull();
    expect(within(panel).getByTestId("mcp-tokens-card")).not.toBeNull();
    expect(within(panel).getByTestId("mcp-quick-connect-card")).not.toBeNull();
    expect(within(panel).getByTestId("mcp-preview-query-card")).not.toBeNull();
    expect(within(panel).getByTestId("mcp-audit-logs-card")).not.toBeNull();
    expect(within(panel).getByTestId("mcp-tools-card")).not.toBeNull();
  });

  it("lists custom domains as a Checkbox multi-select checklist (never Switch) with live counts", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getConnectionInfo)
      .mockResolvedValueOnce(CONNECTION_INFO)
      .mockResolvedValue({
        ...CONNECTION_INFO,
        authorized_domains_count: 2,
        authorized_concepts_count: 42,
      });
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    // 切换到「高级与运行」页签后再验证概念分组开放范围卡
    await user.click(await screen.findByRole("tab", { name: "高级与运行" }));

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
      .mockResolvedValue({
        ...CONNECTION_INFO,
        authorized_domains_count: 0,
        authorized_concepts_count: 0,
      });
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
    expect(screen.queryByTestId("mcp-tokens-card")).toBeNull();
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
    expect(screen.queryByTestId("mcp-domains-count")).toBeNull();

    await user.click(screen.getByTestId("mcp-connection-error-retry"));
    expect(await screen.findByTestId("mcp-domains-count")).not.toBeNull();
    expect(apiClient.getConnectionInfo).toHaveBeenCalledTimes(2);
  });

  it("shows an honest empty state guiding to zone creation when no custom domains exist", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.listDomains).mockResolvedValue({
      domains: [DOMAINS.domains[0]!],
      ontology_version: 2,
    });
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    await user.click(await screen.findByRole("tab", { name: "高级与运行" }));
    const hint = await screen.findByTestId("mcp-empty-scope");
    expect(hint.textContent).toContain("尚无自定义知识域");
    const link = within(hint).getByRole("link", { name: "前往知识域新建" });
    expect(link.getAttribute("href")).toBe("#/glossary");
    // 空态不渲染假清单
    expect(screen.queryByTestId("mcp-domain-checklist")).toBeNull();
  });

  it("lists named tokens with masked metadata only (status, scoped domains, timestamps) and never shows plaintext", async () => {
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    const activeItem = await screen.findByTestId(`mcp-token-item-${TOKENS_ACTIVE_ID}`);
    expect(activeItem.textContent).toContain("Claude Desktop");
    expect(activeItem.textContent).toContain("工程笔记");
    expect(activeItem.textContent).toContain("启用");
    expect(activeItem.textContent).toContain("从未使用");
    const revokedItem = screen.getByTestId(`mcp-token-item-${TOKENS_REVOKED_ID}`);
    expect(
      within(revokedItem).getByTestId(`mcp-token-status-${TOKENS_REVOKED_ID}`).textContent,
    ).toContain("已吊销");
    expect(revokedItem.textContent).toContain("最近使用");
    // 红线：列表只出脱敏元数据，明文令牌绝不进入 DOM（旧单令牌卡已整链删除）
    expect(screen.queryByTestId("mcp-token-card")).toBeNull();
    expect(screen.queryByTestId("mcp-token-masked")).toBeNull();
    expect(screen.queryByTestId("mcp-reset-token")).toBeNull();
    expect(screen.queryByText(NEW_PLAIN_TOKEN)).toBeNull();
    // 吊销行不再提供吊销按钮
    expect(screen.queryByTestId(`btn-revoke-token-${TOKENS_REVOKED_ID}`)).toBeNull();
  });

  it("supports switching token expiry (30d / 365d / never) and resets back to default 90d after creation", async () => {
    const user = userEvent.setup();
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    await screen.findByTestId("mcp-token-create-form");
    const expirySelect = screen.getByTestId("mcp-token-expiry-select");
    expect(expirySelect.querySelector(".ant-segmented-item-selected")?.textContent).toBe("90 天");

    // 切换 30 天签发
    await user.click(within(expirySelect).getByText("30 天"));
    await user.type(screen.getByTestId("mcp-token-name-input"), "短期客户端");
    await user.click(screen.getByTestId(`mcp-token-domain-checkbox-${INTERVIEW_DOMAIN_ID}`));
    await user.click(screen.getByTestId("btn-create-mcp-token"));

    await waitFor(() => expect(apiClient.createToken).toHaveBeenCalledTimes(1));
    const call30 = vi.mocked(apiClient.createToken).mock.calls[0]?.[0];
    expect(typeof call30?.expires_at).toBe("string");
    const delta30 = (Date.parse(call30!.expires_at!) - Date.now()) / 86_400_000;
    expect(delta30).toBeGreaterThan(29.9);
    expect(delta30).toBeLessThanOrEqual(30.1);

    // 创建成功后重置为默认 90 天
    await user.click(await screen.findByTestId("btn-close-created-token"));
    await waitFor(() => {
      flushModalMotion();
      expect(screen.queryByTestId("mcp-token-created-modal")).toBeNull();
    });
    expect(expirySelect.querySelector(".ant-segmented-item-selected")?.textContent).toBe("90 天");

    // 切换 365 天签发
    await user.click(within(expirySelect).getByText("365 天"));
    await user.type(screen.getByTestId("mcp-token-name-input"), "年度客户端");
    await user.click(screen.getByTestId(`mcp-token-domain-checkbox-${INTERVIEW_DOMAIN_ID}`));
    await user.click(screen.getByTestId("btn-create-mcp-token"));

    await waitFor(() => expect(apiClient.createToken).toHaveBeenCalledTimes(2));
    const call365 = vi.mocked(apiClient.createToken).mock.calls[1]?.[0];
    expect(typeof call365?.expires_at).toBe("string");
    const delta365 = (Date.parse(call365!.expires_at!) - Date.now()) / 86_400_000;
    expect(delta365).toBeGreaterThan(364.9);
    expect(delta365).toBeLessThanOrEqual(365.1);

    await user.click(await screen.findByTestId("btn-close-created-token"));
    await waitFor(() => {
      flushModalMotion();
      expect(screen.queryByTestId("mcp-token-created-modal")).toBeNull();
    });

    // 切换永不过期签发（expires_at: null）
    await user.click(within(expirySelect).getByText("永不过期"));
    await user.type(screen.getByTestId("mcp-token-name-input"), "永久客户端");
    await user.click(screen.getByTestId(`mcp-token-domain-checkbox-${INTERVIEW_DOMAIN_ID}`));
    await user.click(screen.getByTestId("btn-create-mcp-token"));

    await waitFor(() => expect(apiClient.createToken).toHaveBeenCalledTimes(3));
    expect(vi.mocked(apiClient.createToken).mock.calls[2]?.[0]).toEqual({
      name: "永久客户端",
      scoped_domain_ids: [INTERVIEW_DOMAIN_ID],
      expires_at: null,
    });
  });

  it("displays expires_at or 永不过期 and shows 已过期 tag only for expired active tokens", async () => {
    vi.mocked(apiClient.listTokens).mockResolvedValue({
      tokens: [
        {
          token_id: "tok-never",
          name: "永久令牌",
          scoped_domain_ids: [ENGINEERING_DOMAIN_ID],
          status: "active",
          created_at: "2026-12-01T10:00:00Z",
          last_used_at: null,
          expires_at: null,
        },
        {
          token_id: "tok-future",
          name: "有效期内令牌",
          scoped_domain_ids: [ENGINEERING_DOMAIN_ID],
          status: "active",
          created_at: "2026-12-01T10:00:00Z",
          last_used_at: null,
          expires_at: "2099-01-01T00:00:00Z",
        },
        {
          token_id: "tok-expired-active",
          name: "已过期启用令牌",
          scoped_domain_ids: [ENGINEERING_DOMAIN_ID],
          status: "active",
          created_at: "2020-01-01T00:00:00Z",
          last_used_at: null,
          expires_at: "2020-04-01T00:00:00Z",
        },
        {
          token_id: "tok-expired-revoked",
          name: "已吊销过期令牌",
          scoped_domain_ids: [ENGINEERING_DOMAIN_ID],
          status: "revoked",
          created_at: "2020-01-01T00:00:00Z",
          last_used_at: null,
          expires_at: "2020-04-01T00:00:00Z",
        },
      ],
    });

    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    expect((await screen.findByTestId("mcp-token-expires-at-tok-never")).textContent).toBe(
      "永不过期",
    );
    expect(screen.queryByTestId("mcp-token-expired-tok-never")).toBeNull();

    expect(screen.getByTestId("mcp-token-expires-at-tok-future").textContent).toContain("到期：");
    expect(screen.queryByTestId("mcp-token-expired-tok-future")).toBeNull();

    expect(screen.getByTestId("mcp-token-expires-at-tok-expired-active").textContent).toContain(
      "到期：",
    );
    expect(screen.getByTestId("mcp-token-expired-tok-expired-active").textContent).toBe("已过期");
    expect(screen.queryByTestId("mcp-token-status-tok-expired-active")).toBeNull();

    expect(screen.getByTestId("mcp-token-expires-at-tok-expired-revoked").textContent).toContain(
      "到期：",
    );
    expect(screen.getByTestId("mcp-token-status-tok-expired-revoked").textContent).toBe("已吊销");
    expect(screen.queryByTestId("mcp-token-expired-tok-expired-revoked")).toBeNull();
  });

  it("creates a token with name + scoped domain subset, shows one-time plaintext with config copies, and hides plaintext after close", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.listTokens)
      .mockResolvedValueOnce(TOKENS)
      .mockResolvedValue({
        tokens: [...TOKENS.tokens, { ...CREATE_RESPONSE.info }],
      });
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    await screen.findByTestId(`mcp-token-item-${TOKENS_ACTIVE_ID}`);
    const writeText = installClipboardSpy();

    // VAL-07：默认域绝不进入可绑定清单
    expect(screen.queryByTestId(`mcp-token-domain-checkbox-${DEFAULT_DOMAIN_ID}`)).toBeNull();

    await user.type(screen.getByTestId("mcp-token-name-input"), "新客户端");
    await user.click(screen.getByTestId(`mcp-token-domain-checkbox-${INTERVIEW_DOMAIN_ID}`));
    await user.click(screen.getByTestId("btn-create-mcp-token"));

    await waitFor(() => expect(apiClient.createToken).toHaveBeenCalledTimes(1));
    const createCall = vi.mocked(apiClient.createToken).mock.calls[0]?.[0];
    expect(createCall).toMatchObject({
      name: "新客户端",
      scoped_domain_ids: [INTERVIEW_DOMAIN_ID],
    });
    expect(typeof createCall?.expires_at).toBe("string");
    const defaultDeltaDays = (Date.parse(createCall!.expires_at!) - Date.now()) / 86_400_000;
    expect(defaultDeltaDays).toBeGreaterThan(89.9);
    expect(defaultDeltaDays).toBeLessThanOrEqual(90.1);

    // 一次性明文弹窗：明文仅此一次展示 + 明确不可再查提示
    const modal = await screen.findByTestId("mcp-token-created-modal");
    expect(within(modal).getByTestId("mcp-token-created-plaintext").textContent).toBe(
      NEW_PLAIN_TOKEN,
    );
    expect(within(modal).getByTestId("mcp-token-once-warning").textContent).toContain(
      "仅显示这一次",
    );
    expect(within(modal).getByTestId("mcp-token-once-warning").textContent).toContain(
      "无法再次查看",
    );

    // 复制两份复制即可用配置（内嵌本次明文令牌）
    await user.click(within(modal).getByTestId("btn-copy-token-stdio-config"));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const stdioCopied = JSON.parse(
      String(writeText.mock.calls[0]?.[0]),
    ) as McpConnectionInfoResponse["stdio_config"];
    expect(stdioCopied.type).toBe("stdio");
    expect(stdioCopied.env.CHEESES_MCP_BEARER_TOKEN).toBe(NEW_PLAIN_TOKEN);
    await user.click(within(modal).getByTestId("btn-copy-token-http-config"));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    const httpCopied = JSON.parse(
      String(writeText.mock.calls[1]?.[0]),
    ) as McpConnectionInfoResponse["http_config"];
    expect(httpCopied.type).toBe("streamable_http");
    expect(httpCopied.headers.Authorization).toBe(`Bearer ${NEW_PLAIN_TOKEN}`);

    // 显式收口后明文绝不再现，列表刷新出新令牌行
    await user.click(within(modal).getByTestId("btn-close-created-token"));
    await waitFor(() => {
      flushModalMotion();
      expect(screen.queryByTestId("mcp-token-created-modal")).toBeNull();
    });
    expect(screen.queryByText(NEW_PLAIN_TOKEN)).toBeNull();
    expect(await screen.findByTestId(`mcp-token-item-${NEW_TOKEN_ID}`)).not.toBeNull();
  });

  it("blocks token creation inline when name is empty and allows 0-domain token creation", async () => {
    const user = userEvent.setup();
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );
    await screen.findByTestId(`mcp-token-item-${TOKENS_ACTIVE_ID}`);

    await user.click(screen.getByTestId("btn-create-mcp-token"));
    expect(screen.getByTestId("mcp-token-create-error").textContent).toContain("请填写令牌名称");
    expect(apiClient.createToken).not.toHaveBeenCalled();

    await user.type(screen.getByTestId("mcp-token-name-input"), "纯目录令牌");
    await user.click(screen.getByTestId("btn-create-mcp-token"));
    await waitFor(() => expect(apiClient.createToken).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.createToken).mock.calls[0]?.[0]).toMatchObject({
      name: "纯目录令牌",
      scoped_domain_ids: [],
    });
  });

  it("revokes an active token independently via Popconfirm and refreshes the list", async () => {
    const user = userEvent.setup();
    let isRevoked = false;
    vi.mocked(apiClient.listTokens).mockImplementation(async () => ({
      tokens: TOKENS.tokens.map((token) =>
        token.token_id === TOKENS_ACTIVE_ID && isRevoked
          ? { ...token, status: "revoked" as const }
          : token,
      ),
    }));
    vi.mocked(apiClient.revokeToken).mockImplementation(async () => {
      isRevoked = true;
      return { revoked: true };
    });
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    await screen.findByTestId(`mcp-token-item-${TOKENS_ACTIVE_ID}`);
    await user.click(screen.getByTestId(`btn-revoke-token-${TOKENS_ACTIVE_ID}`));
    expect(await screen.findByText("确认吊销该令牌？")).not.toBeNull();
    expect(screen.getByText(/立即失效（不影响其他令牌）/)).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "确认吊销" }));
    await waitFor(() => expect(apiClient.revokeToken).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.revokeToken).mock.calls[0]?.[0]).toBe(TOKENS_ACTIVE_ID);

    // 吊销后列表刷新：状态徽标转「已吊销」，吊销按钮消失
    const statusTag = await screen.findByTestId(`mcp-token-status-${TOKENS_ACTIVE_ID}`);
    await waitFor(() => expect(statusTag.textContent).toContain("已吊销"));
    expect(screen.queryByTestId(`btn-revoke-token-${TOKENS_ACTIVE_ID}`)).toBeNull();
    // 其他令牌不受影响
    expect(screen.getByTestId(`mcp-token-item-${TOKENS_REVOKED_ID}`)).not.toBeNull();
  });

  it("falls back to the owner-only forbidden state when the token API answers 403 ROLE_FORBIDDEN", async () => {
    const ApiClientErrorCtor = (await import("@/lib/api-client")).ApiClientError;
    vi.mocked(apiClient.listTokens).mockReset();
    vi.mocked(apiClient.listTokens).mockRejectedValue(
      new ApiClientErrorCtor(403, "ROLE_FORBIDDEN", "仅系统所有者（Owner）可管理命名令牌。"),
    );
    render(
      <Harness>
        <McpPanel />
      </Harness>,
    );

    const forbidden = await screen.findByTestId("mcp-tokens-forbidden");
    expect(forbidden.textContent).toContain("仅系统所有者（Owner）可管理命名令牌");
    // 沿仓内既有 Result 403 无权限形态（SettingsLayout 同款文案语义）
    expect(
      within(forbidden).getByText("签发与吊销属系统级设置，请使用 Owner 账号操作。"),
    ).not.toBeNull();
    // 无权限态不渲染列表、签发表单与一次性弹窗
    expect(screen.queryByTestId("mcp-tokens-list")).toBeNull();
    expect(screen.queryByTestId("mcp-token-create-form")).toBeNull();
    expect(screen.queryByTestId("mcp-token-created-modal")).toBeNull();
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
    expect(mcpItem.textContent).toBe("AI 助手（MCP）");

    // v3.16 W2：6 项导航序：模型与索引 → 隐私保护 → AI 助手（MCP） → 账号与组织 → 备份与恢复 → 运行日志
    const menuItems = Array.from(document.querySelectorAll('[data-testid^="settings-menu-"]'));
    expect(menuItems.map((node) => node.textContent)).toEqual([
      "模型与索引",
      "隐私保护",
      "AI 助手（MCP）",
      "账号与组织",
      "备份与恢复",
      "运行日志",
    ]);

    await user.click(mcpItem);
    expect(await screen.findByTestId("settings-mcp-panel")).not.toBeNull();
    expect(await screen.findByTestId("mcp-scope-card")).not.toBeNull();
    expect(screen.queryByTestId("audit-logs-panel")).toBeNull();
  });
});
