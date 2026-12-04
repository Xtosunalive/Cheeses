// @vitest-environment happy-dom
import { ZonesPanel } from "@/features/settings/ZonesPanel";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type { ListDomainsResponse } from "@cheeses/shared";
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
    listDomains: vi.fn(),
    createDomain: vi.fn(),
    updateDomain: vi.fn(),
    deleteDomain: vi.fn(),
    listConcepts: vi.fn(),
    getDocumentsTree: vi.fn(),
  },
}));

const DEFAULT_DOMAIN: ListDomainsResponse["domains"][number] = {
  id: "d0000001-0000-4000-8000-000000000001",
  name: "默认知识域",
  description: "日常个人知识空间",
  color: "sky",
  ai_accessible: false,
  match_tags: [],
  linked_doc_ids: [],
  linked_dir_prefixes: [],
};

const CUSTOM_DOMAIN: ListDomainsResponse["domains"][number] = {
  id: "d0000002-0000-4000-8000-000000000002",
  name: "工程笔记",
  description: "软件架构与开发实践",
  color: "violet",
  ai_accessible: true,
  match_tags: ["架构"],
  linked_doc_ids: [],
  linked_dir_prefixes: [],
};

function domainsResponse(domains: ListDomainsResponse["domains"]): ListDomainsResponse {
  return { domains, ontology_version: 2 };
}

function PanelHarness() {
  return (
    <AntApp>
      <ToastApiBinding />
      <ZonesPanel />
    </AntApp>
  );
}

describe("SPEC settings → 知识域 panel (ADR-049 / ADR-054② / 契约 07 §1.2)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.listDomains).mockReset();
    vi.mocked(apiClient.listDomains).mockResolvedValue(
      domainsResponse([DEFAULT_DOMAIN, CUSTOM_DOMAIN]),
    );
    vi.mocked(apiClient.updateDomain).mockReset();
    vi.mocked(apiClient.updateDomain).mockImplementation(async (_id, payload) => ({
      domain: { ...CUSTOM_DOMAIN, ...payload },
      ontology_version: 3,
    }));
    vi.mocked(apiClient.createDomain).mockReset();
    vi.mocked(apiClient.deleteDomain).mockReset();
    vi.mocked(apiClient.deleteDomain).mockResolvedValue({ deleted: true, ontology_version: 4 });
    vi.mocked(apiClient.listConcepts).mockReset();
    vi.mocked(apiClient.listConcepts).mockResolvedValue({
      items: [],
      counts: { all: 0, pending: 0, certified: 0, invalid: 0 },
      tags: [],
    });
    vi.mocked(apiClient.getDocumentsTree).mockReset();
    vi.mocked(apiClient.getDocumentsTree).mockResolvedValue({
      tree: [],
      items: [],
      total: 0,
      drifted_count: 0,
    });
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("renders zone cards with the 3px top color strip, AI/MCP switch accessible name and default-domain marker", async () => {
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <PanelHarness />
      </QueryClientProvider>,
    );

    const cards = await screen.findAllByTestId("zone-card");
    expect(cards).toHaveLength(2);

    // getAllByTestId returns in DOM order: default domain first (server list order)
    const defaultCard = cards[0]!;
    expect(defaultCard.getAttribute("data-zone-default")).toBe("true");
    expect(defaultCard.getAttribute("data-ai-accessible")).toBe("false");
    expect(defaultCard.textContent).toContain("默认知识域，不可删除");

    const switches = screen.getAllByRole("switch", { name: "允许 AI / MCP 访问" });
    expect(switches).toHaveLength(2);
    const customSwitch = switches[1] as HTMLButtonElement;
    expect(customSwitch.getAttribute("aria-checked")).toBe("true");
  });

  it("toggles ai_accessible through PATCH /api/domains/:id and updates the switch", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <PanelHarness />
      </QueryClientProvider>,
    );

    const switches = await screen.findAllByRole("switch", { name: "允许 AI / MCP 访问" });
    // default domain off -> on
    await user.click(switches[0]!);

    await waitFor(() => expect(apiClient.updateDomain).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.updateDomain).mock.calls[0]?.[0]).toBe(DEFAULT_DOMAIN.id);
    expect(vi.mocked(apiClient.updateDomain).mock.calls[0]?.[1]).toEqual({ ai_accessible: true });
  });

  it("omits the 删除 action for the default domain (VAL-07)", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.listDomains).mockResolvedValue(domainsResponse([DEFAULT_DOMAIN]));
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <PanelHarness />
      </QueryClientProvider>,
    );

    await screen.findByTestId("zone-card");
    await user.click(screen.getByTestId("zone-card-menu"));
    expect(await screen.findByText("编辑")).not.toBeNull();
    expect(screen.queryByText("删除")).toBeNull();
  });

  it("confirms non-default deletion with the回挂提示 Popconfirm copy", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.listDomains).mockResolvedValue(domainsResponse([CUSTOM_DOMAIN]));
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <PanelHarness />
      </QueryClientProvider>,
    );

    await screen.findByTestId("zone-card");
    await user.click(screen.getByTestId("zone-card-menu"));
    // happy-dom 弹层动画不派发 transitionend（userEvent 会拒绝 display:none 节点），改 fireEvent 直点菜单项
    fireEvent.click(await screen.findByText("删除"));

    const confirmText = await screen.findByText(
      "删除后该域关联概念将回挂默认知识域，关联文档/目录与标签关联一并解除。",
    );
    expect(confirmText).not.toBeNull();

    // AntD Button 会对两字按钮自动插入空格（「删 除」），锚定正则避免误中触发钮
    const confirmButtons = await screen.findAllByRole("button", { name: /^删\s*除$/ });
    fireEvent.click(confirmButtons[0]!);
    await waitFor(() => expect(apiClient.deleteDomain).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.deleteDomain).mock.calls[0]?.[0]).toBe(CUSTOM_DOMAIN.id);
  });

  it("runs the two-step wizard: step 1 basic info → step 2 关联知识范围 → 保存 posts CreateDomainRequest", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.createDomain).mockResolvedValue({
      domain: { ...CUSTOM_DOMAIN, name: "工程笔记", color: "sky" },
      ontology_version: 3,
    });

    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <PanelHarness />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByTestId("btn-create-zone"));
    const modal = await screen.findByTestId("zone-wizard-modal");
    expect(modal).not.toBeNull();
    // 步骤 1：名称 / 6 色选盘 / 简介
    expect(screen.getByTestId("name-input")).not.toBeNull();
    expect(screen.getByTestId("color-option-sky")).not.toBeNull();
    expect(screen.getByTestId("color-option-amber")).not.toBeNull();
    expect(screen.getByTestId("description-input")).not.toBeNull();

    // 名称必填拦截：空名不允许进入下一步
    await user.click(screen.getByTestId("btn-wizard-next"));
    expect(screen.getByTestId("zone-wizard-error").textContent).toContain("名称不能为空");

    await user.type(screen.getByTestId("name-input"), "工程笔记");
    await user.click(screen.getByTestId("color-option-sky"));
    await user.type(screen.getByTestId("description-input"), "软件架构与开发实践");
    await user.click(screen.getByTestId("btn-wizard-next"));

    // 步骤 2：match_tags 标签 Select（QA 选择器对齐）
    const matchTags = await screen.findByTestId("match-tags-select");
    expect(matchTags).not.toBeNull();
    expect(screen.getByTestId("linked-concepts-select")).not.toBeNull();

    await user.click(screen.getByTestId("btn-wizard-save"));
    await waitFor(() => expect(apiClient.createDomain).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(apiClient.createDomain).mock.calls[0]?.[0];
    expect(payload?.name).toBe("工程笔记");
    expect(payload?.color).toBe("sky");
    expect(payload?.ai_accessible).toBe(false);
  });

  it("collects a single checked file under a multi-file directory when parent folder is half-checked", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getDocumentsTree).mockResolvedValue({
      tree: [
        {
          kind: "dir",
          name: "notes",
          path: "notes",
          children: [
            {
              kind: "file",
              name: "a.md",
              path: "notes/a.md",
              document_id: "doc-1",
              status: "synced",
            },
            {
              kind: "file",
              name: "b.md",
              path: "notes/b.md",
              document_id: "doc-2",
              status: "synced",
            },
          ],
        },
      ],
      items: [],
      total: 2,
      drifted_count: 0,
    });
    vi.mocked(apiClient.createDomain).mockResolvedValue({
      domain: { ...CUSTOM_DOMAIN, name: "单文域", linked_doc_ids: ["doc-1"] },
      ontology_version: 4,
    });

    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <PanelHarness />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByTestId("btn-create-zone"));
    await user.type(await screen.findByTestId("name-input"), "单文域");
    await user.click(screen.getByTestId("btn-wizard-next"));
    await user.click(await screen.findByText("补充关联文档/目录（可选，非物理互斥）"));

    const tree = await screen.findByTestId("linked-doc-tree");
    const checkboxes = tree.querySelectorAll(".ant-tree-checkbox");
    // checkboxes[0] = notes/, checkboxes[1] = a.md, checkboxes[2] = b.md
    expect(checkboxes.length).toBeGreaterThanOrEqual(3);
    fireEvent.click(checkboxes[1]!);

    await user.click(screen.getByTestId("btn-wizard-save"));
    await waitFor(() => expect(apiClient.createDomain).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(apiClient.createDomain).mock.calls[0]?.[0];
    expect(payload?.linked_doc_ids).toEqual(["doc-1"]);
    expect(payload?.linked_dir_prefixes).toEqual([]);
  });
});
