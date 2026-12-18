// @vitest-environment happy-dom
import { WikiDraftSection } from "@/features/glossary/WikiDraftSection";
import { DocumentDetailView } from "@/features/sources/DocumentDetailView";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { ToastApiBinding } from "@/lib/toast";
import type {
  DocumentDetailResponse,
  DocumentResolvedDomain,
  ListDomainsResponse,
  WikiDraftResponse,
} from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createInteractiveQueryClient,
  createStaticQueryClient,
  flushModalMotion,
  renderWithQueryClient,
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
    getDocumentDetail: vi.fn(),
    listConcepts: vi.fn(),
    listDomains: vi.fn(),
    runAiDiscovery: vi.fn(),
    getAccessPolicy: vi.fn(),
    updateAccessPolicy: vi.fn(),
    updateDomain: vi.fn(),
    draftWiki: vi.fn(),
    rejectConcept: vi.fn(),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
  },
}));

const ENGINEERING_DOMAIN_ID = "d0000002-0000-4000-8000-000000000002";
const INTERVIEW_DOMAIN_ID = "d0000003-0000-4000-8000-000000000003";
const ARCHIVE_DOMAIN_ID = "d0000004-0000-4000-8000-000000000004";

const DOMAINS: ListDomainsResponse = {
  domains: [
    {
      id: "d0000001-0000-4000-8000-000000000001",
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
      linked_doc_ids: ["doc-dir-1"],
      linked_dir_prefixes: [],
    },
    {
      id: INTERVIEW_DOMAIN_ID,
      name: "面试",
      color: "amber",
      match_tags: [],
      linked_doc_ids: [],
      linked_dir_prefixes: ["interviews"],
    },
  ],
  ontology_version: 2,
};

/** 逐域命中来源夹具：工程=手工挂载（含标签），面试=目录规则，归档=纯标签。 */
const RESOLVED_DOMAINS: DocumentResolvedDomain[] = [
  {
    id: ENGINEERING_DOMAIN_ID,
    name: "工程笔记",
    color: "violet",
    is_default: false,
    reasons: [
      { kind: "linked_doc", detail: "本文手工挂载" },
      { kind: "source_tag", detail: "#架构" },
    ],
  },
  {
    id: INTERVIEW_DOMAIN_ID,
    name: "面试",
    color: "amber",
    is_default: false,
    reasons: [{ kind: "linked_dir", detail: "interviews/" }],
  },
  {
    id: ARCHIVE_DOMAIN_ID,
    name: "归档",
    color: "teal",
    is_default: false,
    reasons: [{ kind: "source_tag", detail: "#复盘" }],
  },
];

function detailResponse(overrides?: {
  documentId?: string;
  relativePath?: string;
  resolvedDomains?: DocumentResolvedDomain[];
  decision?: "allow" | "confirm" | "deny";
  sourceTags?: string[];
  contentMarkdown?: string;
}): DocumentDetailResponse {
  return {
    document: {
      id: overrides?.documentId ?? "doc-dir-1",
      relative_path: overrides?.relativePath ?? "interviews/kafka.md",
      title: "Kafka 实践笔记",
      acknowledged_hash: "sha256:111",
      content_hash: "sha256:111",
      status: "synced",
      source_root: "default",
      mount_status: "mounted",
      excluded_by_blacklist: false,
      ingested_at: "2026-12-02T00:00:00Z",
      acknowledged_at: "2026-12-02T00:00:00Z",
    },
    content_markdown: overrides?.contentMarkdown ?? "# Kafka 实践笔记\n使用 [[Apache Kafka]]。",
    wikilinks: [],
    mentioned_concepts: [],
    resolved_domains: overrides?.resolvedDomains ?? RESOLVED_DOMAINS,
    ai_policy_decision: {
      decision: overrides?.decision ?? "confirm",
      reasons: ["云端模型且范围外"],
    },
    ...(overrides?.sourceTags ? { source_tags: overrides.sourceTags } : {}),
  };
}

const WIKI_DRAFT: WikiDraftResponse = {
  draft_id: "draft-1",
  draft_markdown: "Apache Kafka 是……",
  draft_sha256: "sha256:draft",
  base_file_sha256: "sha256:deadbeef",
  suggested_mode: "fill",
};

function DetailHarness({ documentId }: { documentId: string }) {
  return (
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <DocumentDetailView
          documentId={documentId}
          libraryName="demo-vault"
          onOpenCertifiedConcept={vi.fn()}
          onOpenPendingConcept={vi.fn()}
          onOpenInGraph={vi.fn()}
          onBackToOverview={vi.fn()}
          onOpenZone={vi.fn()}
        />
      </QueryClientProvider>
    </AntApp>
  );
}

/** 静态渲染文档详情（预置 detail 缓存），用于节序与域行结构断言。 */
function renderDetailStatic(documentId: string, detail: DocumentDetailResponse): string {
  const client = createStaticQueryClient();
  client.setQueryData(queryKeys.documentDetail(documentId), detail);
  return renderWithQueryClient(
    client,
    <DocumentDetailView
      documentId={documentId}
      libraryName="demo-vault"
      onOpenCertifiedConcept={vi.fn()}
      onOpenPendingConcept={vi.fn()}
      onOpenInGraph={vi.fn()}
      onBackToOverview={vi.fn()}
      onOpenZone={vi.fn()}
    />,
  );
}

describe("SPEC document detail 所属知识域 section & one-time AI consent (v1.3 ADR-073 / 契约 07 §三.9 / AC-R13-05 / AC-R13-06)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getDocumentDetail).mockReset();
    vi.mocked(apiClient.getDocumentDetail).mockImplementation(async (id: string) =>
      detailResponse({ documentId: id }),
    );
    vi.mocked(apiClient.listConcepts).mockReset();
    vi.mocked(apiClient.listConcepts).mockResolvedValue({
      items: [],
      groups: [],
      counts: { all: 0, pending: 0, certified: 0, invalid: 0 },
      tags: [],
    });
    vi.mocked(apiClient.listDomains).mockReset();
    vi.mocked(apiClient.listDomains).mockResolvedValue(DOMAINS);
    vi.mocked(apiClient.runAiDiscovery).mockReset();
    vi.mocked(apiClient.runAiDiscovery).mockResolvedValue({
      run_id: "run-1",
      status: "completed",
      processed_docs: 1,
      pending_concepts_added: 0,
      clusters_added: 0,
      pending_relations_added: 0,
      pii_redacted_count: 0,
      pii_skipped_count: 0,
      filtered_hallucination_count: 0,
    });
    vi.mocked(apiClient.getAccessPolicy).mockReset();
    vi.mocked(apiClient.getAccessPolicy).mockResolvedValue({
      access_policy: {
        ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
        mcp_exposure: { allowed_domain_ids: [] },
      },
      migrated_from_legacy: false,
      ontology_version: 2,
    });
    vi.mocked(apiClient.updateAccessPolicy).mockReset();
    vi.mocked(apiClient.updateAccessPolicy).mockImplementation(async () => ({
      access_policy: {
        ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
        mcp_exposure: { allowed_domain_ids: [] },
      },
      ontology_version: 3,
    }));
    vi.mocked(apiClient.updateDomain).mockReset();
    vi.mocked(apiClient.updateDomain).mockImplementation(async (id, payload) => ({
      domain: {
        id,
        name: "工程笔记",
        color: "violet",
        match_tags: ["架构"],
        linked_doc_ids: payload.linked_doc_ids ?? [],
        linked_dir_prefixes: [],
      },
      ontology_version: 3,
    }));
    vi.mocked(apiClient.draftWiki).mockReset();
    vi.mocked(apiClient.draftWiki).mockResolvedValue(WIKI_DRAFT);
    vi.mocked(apiClient.rejectConcept).mockReset();
    vi.mocked(apiClient.rejectConcept).mockResolvedValue({ rejected: true });
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("groups 属性 tab rows as 文档属性 → 原文路径 → 所属知识域, drops the duplicate tags section, and keeps concepts on its own tab (M41 Tabs)", () => {
    const html = renderDetailStatic(
      "doc-dir-1",
      detailResponse({
        documentId: "doc-dir-1",
        sourceTags: ["架构"],
        contentMarkdown: "---\ntags: [架构]\n---\n# Kafka 实践笔记\n使用 [[Apache Kafka]]。",
      }),
    );

    const statusIdx = html.indexOf('data-testid="doc-detail-status-badge"');
    const frontmatterIdx = html.indexOf('data-testid="document-frontmatter-section"');
    const pathIdx = html.indexOf('data-testid="document-path-row"');
    const domainsIdx = html.indexOf('data-testid="document-resolved-domains"');
    expect(statusIdx).toBeGreaterThan(-1);
    expect(frontmatterIdx).toBeGreaterThan(-1);
    expect(pathIdx).toBeGreaterThan(frontmatterIdx);
    expect(domainsIdx).toBeGreaterThan(pathIdx);
    // v3.6.2 / M41 信息去重：原文标签节退役（正文行内标签与文档属性已承载同一信息）
    expect(html).not.toContain('data-testid="document-source-tags"');
    expect(html).not.toContain('data-testid="obsidian-file-actions"');
    // 概念独立页签：默认激活属性页时不挂载本文概念
    expect(html).not.toContain('data-testid="document-mentioned-concepts"');
    expect(html).not.toContain(">文档信息<");
    expect(html).not.toContain("划词新建概念");
  });

  it("renders compact domain rows with color dot, name, reason short word; 未归类 when zero hits", () => {
    const html = renderDetailStatic("doc-dir-1", detailResponse({ documentId: "doc-dir-1" }));

    const sectionIdx = html.indexOf('data-testid="document-resolved-domains"');
    const engineeringIdx = html.indexOf(
      `data-testid="document-domain-row" data-domain-id="${ENGINEERING_DOMAIN_ID}"`,
    );
    const interviewIdx = html.indexOf(
      `data-testid="document-domain-row" data-domain-id="${INTERVIEW_DOMAIN_ID}"`,
    );
    const archiveIdx = html.indexOf(
      `data-testid="document-domain-row" data-domain-id="${ARCHIVE_DOMAIN_ID}"`,
    );
    expect(engineeringIdx).toBeGreaterThan(sectionIdx);
    expect(interviewIdx).toBeGreaterThan(engineeringIdx);
    expect(archiveIdx).toBeGreaterThan(interviewIdx);
    // 来源短词逐域对应：挂载 / 目录 / 标签
    expect(html).toContain(">挂载<");
    expect(html).toContain(">目录<");
    expect(html).toContain(">标签<");

    // 零命中 → 单行次级文案「未归类」，且零域行
    const emptyHtml = renderDetailStatic(
      "doc-empty-1",
      detailResponse({ documentId: "doc-empty-1", resolvedDomains: [] }),
    );
    expect(emptyHtml).toContain('data-testid="document-domains-empty"');
    expect(emptyHtml).toContain("未归类");
    expect(emptyHtml).not.toContain('data-testid="document-domain-row"');
  });

  it("shows the unmount button only on manually linked rows, never on rule-matched rows", async () => {
    const user = userEvent.setup();
    render(<DetailHarness documentId="doc-dir-1" />);

    const domainsSection = await screen.findByTestId("document-resolved-domains");
    // 手工挂载行（reasons 含 linked_doc）：行尾显移出钮
    expect(
      within(domainsSection).getByTestId(`btn-unmount-document-domain-${ENGINEERING_DOMAIN_ID}`),
    ).not.toBeNull();
    // 规则命中行（linked_dir / source_tag）：严禁放假删除钮
    expect(
      within(domainsSection).queryByTestId(`btn-unmount-document-domain-${INTERVIEW_DOMAIN_ID}`),
    ).toBeNull();
    expect(
      within(domainsSection).queryByTestId(`btn-unmount-document-domain-${ARCHIVE_DOMAIN_ID}`),
    ).toBeNull();

    // 移出仅写对应域 linked_doc_ids（零安全副作用：绝不触碰 access_policy）
    await user.click(
      within(domainsSection).getByTestId(`btn-unmount-document-domain-${ENGINEERING_DOMAIN_ID}`),
    );
    await waitFor(() => expect(apiClient.updateDomain).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.updateDomain).mock.calls[0]?.[0]).toBe(ENGINEERING_DOMAIN_ID);
    expect(vi.mocked(apiClient.updateDomain).mock.calls[0]?.[1]).toEqual({
      linked_doc_ids: [],
    });
    expect(apiClient.updateAccessPolicy).not.toHaveBeenCalled();
  });

  it("mount popover lists only custom domains, empty state guides to create one, and checking writes linked_doc_ids", async () => {
    const user = userEvent.setup();
    render(<DetailHarness documentId="doc-dir-1" />);

    await screen.findByTestId("document-resolved-domains");
    await user.click(screen.getByTestId("btn-mount-document-domain"));

    // 浮层仅列自定义域：默认域绝不进挂载清单
    const mountBox = await screen.findByTestId(`mount-domain-checkbox-${INTERVIEW_DOMAIN_ID}`);
    expect(
      screen.queryByTestId("mount-domain-checkbox-d0000001-0000-4000-8000-000000000001"),
    ).toBeNull();
    expect(screen.queryByTestId("mount-domains-empty")).toBeNull();

    await user.click(mountBox);
    await waitFor(() => expect(apiClient.updateDomain).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.updateDomain).mock.calls[0]?.[0]).toBe(INTERVIEW_DOMAIN_ID);
    expect(vi.mocked(apiClient.updateDomain).mock.calls[0]?.[1]).toEqual({
      linked_doc_ids: ["doc-dir-1"],
    });
    expect(apiClient.updateAccessPolicy).not.toHaveBeenCalled();
  });

  it("mount popover shows an honest empty state with a create-zone link when no custom domains exist", async () => {
    vi.mocked(apiClient.listDomains).mockResolvedValue({
      domains: [DOMAINS.domains[0]!],
      ontology_version: 2,
    });
    const user = userEvent.setup();
    render(<DetailHarness documentId="doc-dir-1" />);

    await screen.findByTestId("document-resolved-domains");
    await user.click(screen.getByTestId("btn-mount-document-domain"));

    const empty = await screen.findByTestId("mount-domains-empty");
    expect(empty.textContent).toContain("尚无自定义知识域");
    const link = within(empty).getByRole("link", { name: "前往新建知识域" });
    expect(link.getAttribute("href")).toBe("#/glossary");
  });

  it("opens pure-atomic one-time consent modal on 403 AI_CONSENT_REQUIRED with no scope-mutating button (ADR-083)", async () => {
    const ApiClientErrorCtor = (await import("@/lib/api-client")).ApiClientError;
    vi.mocked(apiClient.getDocumentDetail).mockResolvedValue(
      detailResponse({ documentId: "doc-dir-1", decision: "confirm" }),
    );
    vi.mocked(apiClient.runAiDiscovery).mockRejectedValueOnce(
      new ApiClientErrorCtor(403, "AI_CONSENT_REQUIRED", "本文档尚未加入「语义编译 → 允许范围」。"),
    );
    const user = userEvent.setup();
    render(<DetailHarness documentId="doc-dir-1" />);

    // M41：「AI 发现」收进检查器「概念」页签
    await user.click(await screen.findByRole("tab", { name: "概念" }));
    await user.click(await screen.findByTestId("action-ai-discover"));
    const modal = await screen.findByTestId("ai-consent-modal");
    // 纯原子单次确认：仅「取消」+「仅本次分析本文」+ 轻链接，零改策略按钮
    expect(within(modal).getByTestId("btn-ai-consent-once").textContent).toContain(
      "仅本次分析本文",
    );
    expect(within(modal).queryByTestId("btn-ai-consent-allow-scope")).toBeNull();
    const link = within(modal).getByRole("link", { name: "去语义编译配置允许范围" });
    expect(link.getAttribute("href")).toBe("#/settings/ai-discovery");

    await user.click(within(modal).getByTestId("btn-ai-consent-once"));
    await waitFor(() =>
      expect(apiClient.runAiDiscovery).toHaveBeenCalledWith({
        scope: "document",
        document_id: "doc-dir-1",
        one_time_consent: true,
      }),
    );
    expect(apiClient.updateAccessPolicy).not.toHaveBeenCalled();
    flushModalMotion();
    await waitFor(() => expect(screen.queryByTestId("ai-consent-modal")).toBeNull());
  });

  it("keeps AI discovery button clickable and shows unified 1B model-setup guidance toast on 422 unconfigured model (ADR-083)", async () => {
    const ApiClientErrorCtor = (await import("@/lib/api-client")).ApiClientError;
    vi.mocked(apiClient.getDocumentDetail).mockResolvedValue(
      detailResponse({ documentId: "doc-dir-1", decision: "allow" }),
    );
    vi.mocked(apiClient.runAiDiscovery).mockRejectedValueOnce(
      new ApiClientErrorCtor(
        422,
        "VALIDATION_ERROR",
        "尚未配置发现模型，请先在「设置 → 模型」完成配置后再运行语义编译。",
      ),
    );
    const user = userEvent.setup();
    render(<DetailHarness documentId="doc-dir-1" />);

    // M41：「AI 发现」收进检查器「概念」页签
    await user.click(await screen.findByRole("tab", { name: "概念" }));
    const btn = await screen.findByTestId("action-ai-discover");
    expect(btn.getAttribute("disabled")).toBeNull();
    await user.click(btn);
    const toast = await screen.findByTestId("toast-model-unconfigured");
    expect(toast.textContent).toContain("尚未配置发现模型");
    const gotoLink = within(toast).getByTestId("toast-goto-models");
    expect(gotoLink.getAttribute("href")).toBe("#/settings/models");
  });

  it("never opens the consent modal for deny decisions or other error codes and keeps the hard-block error state", async () => {
    const ApiClientErrorCtor = (await import("@/lib/api-client")).ApiClientError;
    vi.mocked(apiClient.getDocumentDetail).mockResolvedValue(
      detailResponse({ documentId: "doc-dir-1", decision: "deny" }),
    );
    vi.mocked(apiClient.runAiDiscovery).mockRejectedValue(
      new ApiClientErrorCtor(403, "AI_CONSENT_REQUIRED", "该文档位于黑名单目录，已硬拦截。"),
    );
    const user = userEvent.setup();
    render(<DetailHarness documentId="doc-dir-1" />);

    // M41：「AI 发现」收进检查器「概念」页签
    await user.click(await screen.findByRole("tab", { name: "概念" }));
    await user.click(await screen.findByTestId("action-ai-discover"));
    await waitFor(() => expect(apiClient.runAiDiscovery).toHaveBeenCalledTimes(1));
    // 黑名单 deny 裁决：就地硬拦截错误态，绝不弹单次确认窗
    expect(screen.queryByTestId("ai-consent-modal")).toBeNull();
    expect(await screen.findByText("该文档位于黑名单目录，已硬拦截。")).not.toBeNull();
    // 兜底：即使错误码同名但裁决为 deny，仍不弹窗
    await user.click(await screen.findByTestId("action-ai-discover"));
    await waitFor(() => expect(apiClient.runAiDiscovery).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("ai-consent-modal")).toBeNull();
  });

  it("concept wiki-draft consent modal offers only one-time consent plus settings link, never an add-dir button", async () => {
    const ApiClientErrorCtor = (await import("@/lib/api-client")).ApiClientError;
    vi.mocked(apiClient.draftWiki).mockRejectedValueOnce(
      new ApiClientErrorCtor(403, "AI_CONSENT_REQUIRED", "概念引用的文档不在「允许范围」内。"),
    );
    const user = userEvent.setup();
    render(
      <AntApp>
        <ToastApiBinding />
        <QueryClientProvider client={createInteractiveQueryClient()}>
          <WikiDraftSection
            conceptId="c-kafka"
            conceptName="Apache Kafka"
            fileSha256="sha256:deadbeef"
            freeBodyMarkdown=""
            isCertified
          />
        </QueryClientProvider>
      </AntApp>,
    );

    await user.click(screen.getByTestId("btn-draft-wiki"));
    const modal = await screen.findByTestId("ai-consent-modal");
    // 主按钮「仅本次起草综述」+ 轻链接；概念可能跨多篇多目录 → 绝不提供加目录按钮
    expect(within(modal).getByTestId("btn-ai-consent-once").textContent).toBe("仅本次起草综述");
    expect(within(modal).queryByTestId("btn-ai-consent-allow-scope")).toBeNull();
    const link = within(modal).getByRole("link", { name: "去语义编译配置允许范围" });
    expect(link.getAttribute("href")).toBe("#/settings/ai-discovery");

    await user.click(within(modal).getByTestId("btn-ai-consent-once"));
    await waitFor(() =>
      expect(apiClient.draftWiki).toHaveBeenCalledWith({
        concept_id: "c-kafka",
        one_time_consent: true,
      }),
    );
  });
});
