// @vitest-environment happy-dom
import { ZoneDetailPage } from "@/features/settings/ZoneDetailPage";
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

// v1.3（ADR-073）：知识域回归纯语义空间，夹具零 `ai_accessible` 字段
const DEFAULT_DOMAIN: ListDomainsResponse["domains"][number] = {
  id: "d0000001-0000-4000-8000-000000000001",
  name: "默认知识域",
  description: "日常个人知识空间",
  color: "sky",
  match_tags: [],
  linked_doc_ids: [],
  linked_dir_prefixes: [],
};

const CUSTOM_DOMAIN: ListDomainsResponse["domains"][number] = {
  id: "d0000002-0000-4000-8000-000000000002",
  name: "工程笔记",
  description: "软件架构与开发实践",
  color: "violet",
  match_tags: ["架构"],
  linked_doc_ids: [],
  linked_dir_prefixes: [],
};

function domainsResponse(domains: ListDomainsResponse["domains"]): ListDomainsResponse {
  return { domains, ontology_version: 2 };
}

function PanelHarness({ onOpenZone = vi.fn() }: { onOpenZone?: (id: string) => void }) {
  return (
    <AntApp>
      <ToastApiBinding />
      <ZonesPanel onOpenZone={onOpenZone} />
    </AntApp>
  );
}

describe("SPEC settings → 知识域 panel & detail page (ADR-049 / ADR-056 / ADR-064 / ADR-073)", () => {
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
      groups: [],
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

  it("renders pure-semantic zone cards with zero authorization switches and navigates on card click", async () => {
    const user = userEvent.setup();
    const onOpenZone = vi.fn();
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <PanelHarness onOpenZone={onOpenZone} />
      </QueryClientProvider>,
    );

    const cards = await screen.findAllByTestId("zone-card");
    expect(cards).toHaveLength(2);
    expect(cards[0]!.getAttribute("data-zone-default")).toBe("true");
    expect(cards[0]!.textContent).toContain("默认知识域，不可删除");

    // AC-R13-01 防回潮：卡片与详情页零 `允许 AI / MCP 访问` 开关与文案（访问边界唯一归 access_policy）
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText("允许 AI / MCP 访问")).toBeNull();
    expect(document.body.textContent).not.toContain("ai_accessible");

    // 直接点击卡片本体跳转至详情页
    await user.click(cards[1]!);
    expect(onOpenZone).toHaveBeenCalledWith(CUSTOM_DOMAIN.id);
  });

  it("omits the 删除 action for the default domain and confirms deletion for custom domains", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.listDomains).mockResolvedValue(domainsResponse([DEFAULT_DOMAIN]));
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <PanelHarness />
      </QueryClientProvider>,
    );

    await screen.findByTestId("zone-card");
    await user.click(screen.getByTestId("zone-card-menu"));
    expect(await screen.findByText("进入配置")).not.toBeNull();
    expect(screen.queryByText("删除")).toBeNull();

    cleanup();
    vi.mocked(apiClient.listDomains).mockResolvedValue(domainsResponse([CUSTOM_DOMAIN]));
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <PanelHarness />
      </QueryClientProvider>,
    );

    await screen.findByTestId("zone-card");
    await user.click(screen.getByTestId("zone-card-menu"));
    fireEvent.click(await screen.findByText("删除"));

    expect(
      await screen.findByText(
        "删除后该域关联概念将回挂默认知识域，关联文档/目录与标签关联一并解除。",
      ),
    ).not.toBeNull();
    const confirmButtons = await screen.findAllByRole("button", { name: /^删\s*除$/ });
    fireEvent.click(confirmButtons[0]!);
    await waitFor(() => expect(apiClient.deleteDomain).toHaveBeenCalledWith(CUSTOM_DOMAIN.id));
  });

  it("creates a new zone via single-step CreateZoneModal without any authorization fields", async () => {
    const user = userEvent.setup();
    const onOpenZone = vi.fn();
    vi.mocked(apiClient.createDomain).mockResolvedValue({
      domain: { ...CUSTOM_DOMAIN, id: "new-zone-1", name: "研究资料", color: "sky" },
      ontology_version: 3,
    });

    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <PanelHarness onOpenZone={onOpenZone} />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByTestId("btn-create-zone"));
    expect(await screen.findByTestId("create-zone-modal")).not.toBeNull();

    await user.click(screen.getByTestId("btn-create-zone-submit"));
    expect(screen.getByTestId("create-zone-error").textContent).toContain("名称不能为空");

    await user.type(screen.getByTestId("name-input"), "研究资料");
    await user.click(screen.getByTestId("color-option-sky"));
    await user.type(screen.getByTestId("description-input"), "论文与架构调研");
    await user.click(screen.getByTestId("btn-create-zone-submit"));

    await waitFor(() => expect(apiClient.createDomain).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(apiClient.createDomain).mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload).toMatchObject({ name: "研究资料", color: "sky" });
    // 零兼容层：写请求绝不携带已废除的 `ai_accessible`（服务端 .strict() 传即 422）
    expect(payload).not.toHaveProperty("ai_accessible");
    await waitFor(() => expect(onOpenZone).toHaveBeenCalledWith("new-zone-1"));
  });

  it("edits zone detail page with lightweight linked items list (no full checkbox tree, ADR-083)", async () => {
    const user = userEvent.setup();
    const onOpenDocument = vi.fn();
    vi.mocked(apiClient.listDomains).mockResolvedValue(
      domainsResponse([
        DEFAULT_DOMAIN,
        {
          ...CUSTOM_DOMAIN,
          linked_doc_ids: ["doc-1"],
          linked_dir_prefixes: ["notes"],
        },
      ]),
    );
    vi.mocked(apiClient.getDocumentsTree).mockResolvedValue({
      tree: [],
      items: [
        {
          id: "doc-1",
          relative_path: "notes/a.md",
          title: "a.md",
          content_hash: "sha256:aaa",
          acknowledged_hash: "sha256:aaa",
          status: "synced",
          source_root: "default",
          mount_status: "mounted",
          excluded_by_blacklist: false,
          ingested_at: "2026-04-12T00:00:00Z",
          acknowledged_at: "2026-04-12T00:00:00Z",
          concepts_count: 0,
          pending_count: 0,
        },
      ],
      total: 1,
      drifted_count: 0,
    });

    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <AntApp>
          <ToastApiBinding />
          <ZoneDetailPage
            zoneId={CUSTOM_DOMAIN.id}
            onBack={vi.fn()}
            onOpenDocument={onOpenDocument}
          />
        </AntApp>
      </QueryClientProvider>,
    );

    await screen.findByTestId("zone-detail-page");
    // 已有 match_tags 与基本信息准确回显，不重置
    expect((screen.getByTestId("name-input") as HTMLInputElement).value).toBe("工程笔记");
    expect(screen.getByText("架构")).not.toBeNull();
    // AC-R13-01 防回潮：详情页头零授权开关
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText("允许 AI / MCP 访问")).toBeNull();
    // ADR-083：知识域页撤除全库目录勾选树，改为已挂载文档/目录轻量列表
    expect(screen.queryByTestId("linked-doc-tree")).toBeNull();
    expect(screen.getByTestId("zone-linked-items")).not.toBeNull();
    expect(screen.getByTestId("zone-linked-dir-notes")).not.toBeNull();
    expect(screen.getByTestId("zone-linked-doc-doc-1")).not.toBeNull();

    // 点击已挂载文档名打开文档
    await user.click(screen.getByRole("button", { name: "a" }));
    expect(onOpenDocument).toHaveBeenCalledWith("doc-1");

    // 移出已挂载目录并保存
    await user.click(screen.getByTestId("btn-remove-zone-dir-notes"));
    expect(screen.queryByTestId("zone-linked-dir-notes")).toBeNull();

    await user.click(screen.getByTestId("btn-save-zone"));
    await waitFor(() => expect(apiClient.updateDomain).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.updateDomain).mock.calls[0]?.[1]).toMatchObject({
      linked_doc_ids: ["doc-1"],
      linked_dir_prefixes: [],
    });
    const patchPayload = vi.mocked(apiClient.updateDomain).mock.calls[0]?.[1] as Record<
      string,
      unknown
    >;
    expect(patchPayload).not.toHaveProperty("ai_accessible");
  });

  it("renders read-only fallback summary instead of an editable concept picker on the default zone", async () => {
    vi.mocked(apiClient.listConcepts).mockResolvedValue({
      items: [
        {
          id: "c-1",
          domain_ids: [DEFAULT_DOMAIN.id],
          name: "兜底概念甲",
          aliases: [],
          summary: "摘要",
          key_points_preview: [],
          tags: [],
          certification: "certified",
          format_status: "valid",
          note_path: "concepts/c-1.md",
          properties_count: 0,
          relations_count: 0,
          evidence_count: 0,
        },
      ],
      groups: [],
      counts: { all: 1, pending: 0, certified: 1, invalid: 0 },
      tags: [],
    });

    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <AntApp>
          <ToastApiBinding />
          <ZoneDetailPage zoneId={DEFAULT_DOMAIN.id} onBack={vi.fn()} onOpenDocument={vi.fn()} />
        </AntApp>
      </QueryClientProvider>,
    );

    const readonlyBox = await screen.findByTestId("default-zone-concepts-readonly");
    expect(readonlyBox.textContent).toContain("当前共 1 个");
    expect(screen.queryByTestId("linked-concepts-select")).toBeNull();
  });

  it("keeps the zone detail page as two titled cards in order: 基本信息 → 关联知识范围", async () => {
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <AntApp>
          <ToastApiBinding />
          <ZoneDetailPage zoneId={CUSTOM_DOMAIN.id} onBack={vi.fn()} onOpenDocument={vi.fn()} />
        </AntApp>
      </QueryClientProvider>,
    );

    await screen.findByTestId("zone-detail-page");

    // 卡结构不变（ADR-064 不拆同类元素）：恰为两张带标题卡，按「基本信息 → 关联知识范围」排列
    const follows = (first: Element, second: Element): boolean =>
      Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
    const basicTitle = screen.getByText("基本信息");
    const scopeTitle = screen.getByText("关联知识范围");
    expect(follows(basicTitle, scopeTitle)).toBe(true);

    // 两卡内容不混装：基本资料表单位于「基本信息」卡内，标签 / 概念 / 文档勾选位于「关联知识范围」卡内
    const nameInput = screen.getByTestId("name-input");
    const descriptionInput = screen.getByTestId("description-input");
    const matchTagsSelect = screen.getByTestId("match-tags-select");
    expect(follows(basicTitle, nameInput)).toBe(true);
    expect(follows(basicTitle, descriptionInput)).toBe(true);
    expect(follows(descriptionInput, scopeTitle)).toBe(true);
    expect(follows(scopeTitle, matchTagsSelect)).toBe(true);
  });
});
