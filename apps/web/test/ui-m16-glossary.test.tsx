// @vitest-environment happy-dom
import { CertifiedConceptDetail } from "@/features/glossary/CertifiedConceptDetail";
import { GlossaryWorkspace } from "@/features/glossary/GlossaryWorkspace";
import { PendingConceptDetail } from "@/features/glossary/PendingConceptDetail";
import { DocumentAuthorSection } from "@/features/sources/DocumentAuthorSection";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { AuthProvider } from "@/lib/auth-context";
import { ToastApiBinding } from "@/lib/toast";
import { DEFAULT_DOMAIN_ID } from "@cheeses/shared";
import type {
  ConceptActivityResponse,
  ConceptDetailResponse,
  ConceptObservabilityResponse,
  DomainAssetsTreeResponse,
  ListConceptsResponse,
  ListDomainsResponse,
  ListOrgUsersResponse,
  PendingConceptDetailResponse,
} from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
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
    getAuthStatus: vi.fn(),
    listDomains: vi.fn(),
    listConcepts: vi.fn(),
    listOrgUsers: vi.fn(),
    getDomainAssetsTree: vi.fn(),
    putDomainStewards: vi.fn(),
    getConceptDetail: vi.fn(),
    getPendingConceptDetail: vi.fn(),
    getConceptActivity: vi.fn(),
    getConceptObservability: vi.fn(),
    getGraph: vi.fn(),
    updateConcept: vi.fn(),
    patchDocumentAuthor: vi.fn(),
    wakeup: vi.fn(),
    listPendingRelations: vi.fn(),
  },
}));

const DOMAINS: ListDomainsResponse = {
  domains: [
    {
      id: DEFAULT_DOMAIN_ID,
      name: "默认知识域",
      description: "",
      color: "sky",
      match_tags: [],
      linked_doc_ids: [],
      linked_dir_prefixes: [],
    },
    {
      id: "dom-eng",
      name: "工程笔记",
      description: "软件工程与架构规范",
      color: "violet",
      match_tags: ["架构"],
      linked_doc_ids: [],
      linked_dir_prefixes: [],
      steward_user_ids: ["u-bob"],
    },
  ],
  ontology_version: 2,
};

const ORG_USERS: ListOrgUsersResponse = {
  users: [
    {
      user_id: "u-owner",
      external_ref: null,
      employee_code: "001",
      name: "王架构",
      aliases: [],
      department_id: "d-1",
      department_name: "架构部",
      role_title: "Owner",
      email: "wang@example.com",
      phone: "",
      status: "active",
      source: "local",
      updated_at: "2026-12-07T00:00:00Z",
    },
    {
      user_id: "u-bob",
      external_ref: null,
      employee_code: "002",
      name: "李后端",
      aliases: [],
      department_id: "d-1",
      department_name: "平台组",
      role_title: "Steward",
      email: "li@example.com",
      phone: "",
      status: "active",
      source: "local",
      updated_at: "2026-12-07T00:00:00Z",
    },
  ],
  accounts: [],
};

const CONCEPTS_LIST: ListConceptsResponse = {
  items: [
    {
      id: "c-token",
      domain_ids: ["dom-eng"],
      name: "Token",
      aliases: ["令牌"],
      summary: "认证令牌",
      key_points_preview: ["用于身份验证"],
      tags: ["架构"],
      certification: "certified",
      format_status: "valid",
      note_path: "concepts/token.md",
      properties_count: 1,
      relations_count: 1,
      evidence_count: 2,
    },
  ],
  groups: [],
  counts: { all: 1, pending: 2, certified: 1, invalid: 0 },
  tags: ["架构"],
};

const ASSETS_TREE: DomainAssetsTreeResponse = {
  domain_id: "dom-eng",
  tree: [
    {
      name: "eng",
      path: "eng",
      kind: "dir",
      children: [
        {
          name: "auth.md",
          path: "eng/auth.md",
          kind: "file",
          document_id: "doc-auth",
          status: "synced",
        },
      ],
    },
  ],
  items: [],
  total: 1,
};

const CONCEPT_DETAIL: ConceptDetailResponse = {
  concept: {
    id: "c-token",
    domain_ids: ["dom-eng"],
    name: "Token",
    aliases: ["令牌"],
    summary: "认证令牌",
    key_points: ["用于身份验证"],
    tags: ["架构"],
    properties: { owner: "平台组" },
    evidence: [
      {
        document_id: "doc-mine",
        relative_path: "eng/my-auth.md",
        content_hash: "sha256:1",
        locator: "L10",
        excerpt: "本人文档摘录",
      },
      {
        document_id: "doc-other",
        relative_path: "",
        content_hash: "sha256:2",
        locator: "L5",
        excerpt: "他人文档摘录内容",
      },
    ],
    certification: "certified",
    format_status: "valid",
    lifecycle: "active",
    ontology_version: 2,
    note_path: "concepts/token.md",
  },
  file_sha256: "sha256:file-1",
  free_body_markdown: "## 说明与思考\n正文",
  evidence: [
    {
      document_id: "doc-mine",
      relative_path: "eng/my-auth.md",
      content_hash: "sha256:1",
      locator: "L10",
      excerpt: "本人文档摘录",
      source_exists: true,
      source_status: "synced",
      document_title: "我的认证笔记",
      can_open_source: true,
    },
    {
      document_id: "doc-other",
      relative_path: "",
      content_hash: "sha256:2",
      locator: "L5",
      excerpt: "他人文档摘录内容",
      source_exists: true,
      source_status: "synced",
      document_title: "协作者保密设计文档",
      can_open_source: false,
    },
  ],
  evidence_by_document: [
    {
      document_id: "doc-mine",
      relative_path: "eng/my-auth.md",
      document_title: "我的认证笔记",
      can_open_source: true,
      source_exists: true,
      source_status: "synced",
      items: [
        {
          document_id: "doc-mine",
          relative_path: "eng/my-auth.md",
          content_hash: "sha256:1",
          locator: "L10",
          excerpt: "本人文档摘录",
          source_exists: true,
          source_status: "synced",
          document_title: "我的认证笔记",
          can_open_source: true,
        },
      ],
    },
    {
      document_id: "doc-other",
      relative_path: "",
      document_title: "协作者保密设计文档",
      can_open_source: false,
      source_exists: true,
      source_status: "synced",
      items: [
        {
          document_id: "doc-other",
          relative_path: "",
          content_hash: "sha256:2",
          locator: "L5",
          excerpt: "他人文档摘录内容",
          source_exists: true,
          source_status: "synced",
          document_title: "协作者保密设计文档",
          can_open_source: false,
        },
      ],
    },
  ],
  all_sources_removed: false,
  relations: [
    {
      id: "rel-1",
      source_id: "c-token",
      target_id: "c-auth",
      relation_type: "broader",
      rationale: "Token 属于 Auth 体系",
      evidence: [],
      assertion_origin: "explicit_human",
      certification: "certified",
      lifecycle: "active",
      direction: "outgoing",
      peer_id: "c-auth",
      peer_name: "Auth",
      relation_display_name: "上位概念",
    },
  ],
  pending_relations: [],
};

const ACTIVITY: ConceptActivityResponse = {
  events: [
    {
      event_id: "ev-1",
      target_kind: "concept",
      target_id: "c-token",
      actor_user_id: "u-owner",
      actor_display: "王架构",
      event_type: "concept.confirm",
      summary: "确认概念 Token",
      payload: {},
      created_at: "2026-12-07T01:00:00Z",
    },
  ],
};

const OBSERVABILITY: ConceptObservabilityResponse = {
  concept_id: "c-token",
  drift_status: "synced",
  drifted_doc_count: 0,
  pii_tagged: false,
  mcp_accessible: true,
  evidence_doc_count: 2,
  updated_at: "2026-12-07T02:00:00Z",
  created_by_user_id: "u-owner",
  updated_by_user_id: "u-bob",
  created_by_display: "王架构",
  updated_by_display: "李后端",
};

const PENDING_DETAIL: PendingConceptDetailResponse = {
  pending_key: "pk-1",
  name: "Session",
  certification: "pending",
  evidence: [
    {
      document_id: "doc-mine",
      relative_path: "eng/my-auth.md",
      content_hash: "sha256:1",
      locator: "L3",
      excerpt: "会话摘录",
      source_exists: true,
      source_status: "synced",
    },
  ],
};

function Harness({ children }: { children: React.ReactNode }) {
  return (
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <AuthProvider>{children}</AuthProvider>
      </QueryClientProvider>
    </AntApp>
  );
}

describe("SPEC v2.0 M16 Glossary IA, 7 Tabs, Steward & Author Isolation (ADR-090 / ADR-094)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getAuthStatus).mockResolvedValue({
      authenticated: true,
      needs_bootstrap: false,
      auth_mode: "required",
      oidc_enabled: false,
      account: {
        account_id: "acc-1",
        username: "owner",
        system_role: "owner",
      },
      user: {
        user_id: "u-owner",
        name: "王架构",
        department_id: "d-1",
        role_title: "Owner",
        email: "wang@example.com",
      },
      steward_domain_ids: [],
    });
    vi.mocked(apiClient.listDomains).mockResolvedValue(DOMAINS);
    vi.mocked(apiClient.listConcepts).mockResolvedValue(CONCEPTS_LIST);
    vi.mocked(apiClient.listOrgUsers).mockResolvedValue(ORG_USERS);
    vi.mocked(apiClient.getDomainAssetsTree).mockResolvedValue(ASSETS_TREE);
    vi.mocked(apiClient.putDomainStewards).mockResolvedValue({
      domain: { ...DOMAINS.domains[1]!, steward_user_ids: ["u-bob"] },
      ontology_version: 3,
    });
    vi.mocked(apiClient.getConceptDetail).mockResolvedValue(CONCEPT_DETAIL);
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(PENDING_DETAIL);
    vi.mocked(apiClient.getConceptActivity).mockResolvedValue(ACTIVITY);
    vi.mocked(apiClient.getConceptObservability).mockResolvedValue(OBSERVABILITY);
    vi.mocked(apiClient.getGraph).mockResolvedValue({ center_id: "c-token", nodes: [], edges: [] });
    vi.mocked(apiClient.updateConcept).mockResolvedValue({
      concept: CONCEPT_DETAIL.concept,
      file_sha256: "sha256:file-2",
      ontology_version: 3,
    });
    vi.mocked(apiClient.wakeup).mockResolvedValue({
      concept_id: "c-token",
      name: "Token",
      suggestions: [],
    });
    vi.mocked(apiClient.listPendingRelations).mockResolvedValue({ items: [], total: 0 });
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
    vi.clearAllMocks();
  });

  it("renders GlossaryWorkspace left domain tree, domain header, Steward assignment, and 关联资产 tab", async () => {
    const user = userEvent.setup();
    const onOpenDocument = vi.fn();

    render(
      <Harness>
        <GlossaryWorkspace
          onOpenCertified={vi.fn()}
          onOpenPending={vi.fn()}
          onOpenCreateConcept={vi.fn()}
          onOpenDocument={onOpenDocument}
          onJumpTarget={vi.fn()}
        />
      </Harness>,
    );

    expect(await screen.findByTestId("glossary-tree-all")).not.toBeNull();
    expect(screen.getByTestId("glossary-tree-pending")).not.toBeNull();
    // ADR-095：左树撤「未归域」入口（未归域候选并入「待我处理」）
    expect(screen.queryByTestId("glossary-tree-unassigned")).toBeNull();

    const domainBtns = await screen.findAllByTestId("glossary-domain-item");
    // ADR-095：默认知识域为知识域列表末位节点（对齐契约 07 §4.1 线框），计数含默认域
    expect(domainBtns.map((el) => el.getAttribute("data-domain-id"))).toEqual([
      "dom-eng",
      DEFAULT_DOMAIN_ID,
    ]);
    // v3.5 M32（ADR-110 ①）：上半组补分组标题「全局视图」，域计数为裸数字（检查单 #16）
    expect(screen.getByText("全局视图")).toBeTruthy();
    expect(screen.getByText("知识域 2")).toBeTruthy();
    expect(screen.queryByText(/知识域（\d+）/)).toBeNull();
    const engBtn = domainBtns.find((el) => el.getAttribute("data-domain-id") === "dom-eng");
    expect(engBtn).toBeDefined();
    await user.click(engBtn!);

    const header = await screen.findByTestId("glossary-domain-header");
    expect(header.textContent).not.toContain("工程笔记");
    expect(header.textContent).toContain("软件工程与架构规范");
    expect(header.textContent).toContain("李后端");
    expect(screen.getByTestId("btn-assign-stewards")).not.toBeNull();
    // v3.5 M32（ADR-110 ④）：域头单行——维护者胶囊为中性样式（零彩底 Tag），右上保留纯图标编辑入口
    expect(header.querySelector(".ant-tag")).toBeNull();
    expect(screen.getByTestId("btn-edit-domain")).not.toBeNull();
    expect(header.textContent).not.toContain("暂无知识域描述");

    await user.click(screen.getByTestId("glossary-tab-assets"));
    const assetFile = await screen.findByTestId("glossary-asset-file");
    await user.click(assetFile);
    expect(onOpenDocument).toHaveBeenCalledWith("doc-auth");

    // 默认知识域节点一键直达默认域页面（域头 + 概念 / 关联资产 双 Tab）
    const defaultBtn = domainBtns.find(
      (el) => el.getAttribute("data-domain-id") === DEFAULT_DOMAIN_ID,
    );
    expect(defaultBtn?.textContent).toContain("默认知识域");
    await user.click(defaultBtn!);
    // v3.5 M32：空描述不再出现「暂无知识域描述」占位，Owner 见轻量「添加说明」入口
    expect(await screen.findByTestId("btn-add-domain-description")).toBeTruthy();
    expect(screen.queryByText("暂无知识域描述")).toBeNull();
    expect(screen.getByTestId("glossary-tab-concepts")).toBeTruthy();
    expect(screen.getByTestId("glossary-tab-assets")).toBeTruthy();
  });

  it("renders all 7 Concept Detail tabs with real API data and masks non-owner asset paths (ADR-094)", async () => {
    const user = userEvent.setup();
    const onOpenDocument = vi.fn();

    render(
      <Harness>
        <CertifiedConceptDetail
          conceptId="c-token"
          libraryName="demo"
          onOpenConcept={vi.fn()}
          onOpenPendingConcept={vi.fn()}
          onOpenDocument={onOpenDocument}
          onOpenInGraph={vi.fn()}
          onBackToOrigin={vi.fn()}
        />
      </Harness>,
    );

    await screen.findByTestId("certified-concept-detail");
    expect(screen.getByTestId("concept-tab-overview")).not.toBeNull();
    expect(screen.getByTestId("concept-tab-terms")).not.toBeNull();
    expect(screen.getByTestId("concept-tab-assets")).not.toBeNull();
    expect(screen.getByTestId("concept-tab-graph")).not.toBeNull();
    expect(screen.getByTestId("concept-tab-activity")).not.toBeNull();
    expect(screen.getByTestId("concept-tab-properties")).not.toBeNull();
    expect(screen.getByTestId("concept-tab-observability")).not.toBeNull();

    // 术语 Tab: BROADER 列表
    await user.click(screen.getByTestId("concept-tab-terms"));
    const broader = await screen.findByTestId("term-broader-item");
    expect(broader.textContent).toContain("Auth");

    // 资产 Tab: 他人材料不暴露路径、不可点击跳转，本人材料可跳转
    await user.click(screen.getByTestId("concept-tab-assets"));
    const tabAssets = await screen.findByTestId("concept-assets-tab");
    const groups = within(tabAssets).getAllByTestId("evidence-document-group");
    expect(groups).toHaveLength(2);
    expect(groups[1]!.getAttribute("data-can-open")).toBe("false");
    expect(groups[1]!.getAttribute("data-document-path")).toBeNull();
    expect(groups[1]!.textContent).toContain("协作者保密设计文档");
    expect(within(tabAssets).getByTestId("evidence-restricted-source")).not.toBeNull();

    // 活动信息流 Tab
    await user.click(screen.getByTestId("concept-tab-activity"));
    const eventItem = await screen.findByTestId("activity-event-item");
    expect(eventItem.textContent).toContain("确认概念 Token");

    // 自定义属性 Tab
    await user.click(screen.getByTestId("concept-tab-properties"));
    expect(((await screen.findByTestId("prop-key-0")) as HTMLInputElement).value).toBe("owner");

    // 数据观测 Tab
    await user.click(screen.getByTestId("concept-tab-observability"));
    expect((await screen.findByTestId("obs-drift-status")).textContent).toContain("来源同步正常");
    expect((await screen.findByTestId("obs-evidence-doc-count")).textContent).toBe("2");
  });

  it("displays '出处摘录将对团队可见' notice on PendingConceptDetail", async () => {
    render(
      <Harness>
        <PendingConceptDetail
          pendingKey="pk-1"
          onConfirmed={vi.fn()}
          onRejected={vi.fn()}
          onBackToOrigin={vi.fn()}
          onOpenDocument={vi.fn()}
        />
      </Harness>,
    );

    const notice = await screen.findByTestId("confirm-excerpt-visibility-notice");
    expect(notice.textContent).toContain("出处摘录将对团队可见");
  });

  it("allows Contributor to claim unowned document and handles 409 AUTHOR_LOCKED_BY_MEMBER_DIR", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getAuthStatus).mockResolvedValue({
      authenticated: true,
      needs_bootstrap: false,
      auth_mode: "required",
      oidc_enabled: false,
      account: {
        account_id: "acc-2",
        username: "bob",
        system_role: "contributor",
      },
      user: {
        user_id: "u-bob",
        name: "李后端",
        department_id: "d-1",
        role_title: "Steward",
        email: "li@example.com",
      },
      steward_domain_ids: [],
    });
    vi.mocked(apiClient.patchDocumentAuthor).mockRejectedValueOnce(
      new ApiClientError(409, "AUTHOR_LOCKED_BY_MEMBER_DIR", "locked"),
    );

    render(
      <Harness>
        <DocumentAuthorSection documentId="doc-1" authorUserId={null} />
      </Harness>,
    );

    const claimBtn = await screen.findByTestId("btn-claim-document-author");
    await user.click(claimBtn);
    await waitFor(() =>
      expect(apiClient.patchDocumentAuthor).toHaveBeenCalledWith("doc-1", {
        author_user_id: "u-bob",
      }),
    );
    const alert = await screen.findByTestId("document-author-locked-alert");
    expect(alert.textContent).toContain("目录规则锁定");
  });
});
