// @vitest-environment happy-dom
import { PendingConceptDetail } from "@/features/glossary/PendingConceptDetail";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type { ListDomainsResponse, PendingConceptDetailResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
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
    getPendingConceptDetail: vi.fn(),
    confirmConcept: vi.fn(),
    rejectConcept: vi.fn(),
    listDomains: vi.fn(),
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
  },
}));

const DOMAINS: ListDomainsResponse = {
  domains: [
    {
      id: "default",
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
      description: "",
      color: "violet",
      match_tags: ["架构"],
      linked_doc_ids: [],
      linked_dir_prefixes: [],
    },
  ],
  ontology_version: 1,
};

const SUGGESTED_PENDING: PendingConceptDetailResponse = {
  pending_key: "退避重试",
  name: "退避重试",
  certification: "pending",
  draft_summary: "按递增间隔重试失败请求以保护下游服务的容错策略。",
  draft_key_points: ["降低下游瞬时压力"],
  ready_to_confirm: true,
  suggested_domain_ids: ["dom-eng"],
  evidence: [
    {
      document_id: "doc-msg",
      relative_path: "notes/messaging.md",
      content_hash: "sha256:msg",
      locator: "L9",
      excerpt: "同时配合退避重试机制降低下游压力。",
      source_exists: true,
      source_status: "synced",
    },
  ],
};

function renderDetail(mode: "page" | "drawer" = "page") {
  const qc = createInteractiveQueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <AntApp>
        <ToastApiBinding />
        <PendingConceptDetail
          pendingKey="退避重试"
          mode={mode}
          onConfirmed={vi.fn()}
          onRejected={vi.fn()}
          onOpenDocument={vi.fn()}
        />
      </AntApp>
    </QueryClientProvider>,
  );
}

function selectionItem(label: string): HTMLElement {
  const items = screen
    .getAllByTitle(label)
    .filter((node) => node.classList.contains("ant-select-selection-item"));
  const node = items[0];
  if (!node) {
    throw new Error(`未找到已选知识域：${label}`);
  }
  return node;
}

describe("v2.0 ADR-095 UI: 候选确认表单「所属知识域」预填建议域，可清空", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
    vi.mocked(apiClient.getPendingConceptDetail).mockResolvedValue(SUGGESTED_PENDING);
    vi.mocked(apiClient.listDomains).mockResolvedValue(DOMAINS);
    vi.mocked(apiClient.confirmConcept).mockResolvedValue({
      concept: {
        id: "c-retry",
        name: "退避重试",
        summary: SUGGESTED_PENDING.draft_summary!,
        key_points: SUGGESTED_PENDING.draft_key_points!,
        aliases: [],
        tags: [],
        domain_ids: ["dom-eng"],
        properties: {},
        certification: "certified",
        lifecycle: "active",
        format_status: "valid",
        note_path: "concepts/退避重试.md",
        ontology_version: 2,
        evidence: [],
      },
      file_sha256: "sha256:retry",
      ontology_version: 2,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("prefills the suggested domain in the page side panel and sends it as domain_ids on confirm", async () => {
    const user = userEvent.setup();
    renderDetail("page");

    const select = await screen.findByTestId("pending-domain-select");
    // 页面右侧栏由节标题承载「所属知识域」，选择器内不重复标题；全页恰一个选择器
    expect(within(select).queryByText("所属知识域")).toBeNull();
    expect(screen.getAllByTestId("pending-domain-select")).toHaveLength(1);
    await waitFor(() => {
      expect(selectionItem("工程笔记")).toBeTruthy();
    });

    await user.click(screen.getByTestId("btn-confirm-concept"));
    await waitFor(() => {
      expect(apiClient.confirmConcept).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(apiClient.confirmConcept).mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ pending_key: "退避重试", domain_ids: ["dom-eng"] }),
    );
  });

  it("falls back to the default domain when the prefilled domain is cleared", async () => {
    const user = userEvent.setup();
    renderDetail("drawer");

    // 抽屉态：选择器内嵌于表单流，自带「所属知识域」标签
    const select = await screen.findByTestId("pending-domain-select");
    expect(within(select).getByText("所属知识域")).toBeTruthy();
    await waitFor(() => {
      expect(selectionItem("工程笔记")).toBeTruthy();
    });

    await user.click(selectionItem("工程笔记").querySelector(".ant-select-selection-item-remove")!);
    await waitFor(() => {
      expect(screen.queryByTitle("工程笔记")).toBeNull();
    });

    await user.click(screen.getByTestId("btn-confirm-concept"));
    await waitFor(() => {
      expect(apiClient.confirmConcept).toHaveBeenCalledTimes(1);
    });
    const payload = vi.mocked(apiClient.confirmConcept).mock.calls[0]?.[0] as Record<
      string,
      unknown
    >;
    expect(payload.pending_key).toBe("退避重试");
    expect("domain_ids" in payload).toBe(false);
  });

  it("keeps rendering when the domain list fails to load and shows a plain-language label instead of the raw id", async () => {
    vi.mocked(apiClient.listDomains).mockRejectedValue(
      new ApiClientError(500, "INTERNAL_ERROR", "知识域列表加载失败"),
    );
    renderDetail("page");
    await screen.findByTestId("pending-domain-select");
    await waitFor(() => {
      expect(selectionItem("知识域加载失败")).toBeTruthy();
    });
    // 加载失败不等于已删除：既不裸露底层标识，也不误报「已删除」
    expect(screen.queryByTitle("dom-eng")).toBeNull();
    expect(screen.queryByTitle("已删除的知识域")).toBeNull();
  });

  it("labels a prefilled domain that no longer exists as deleted instead of exposing its id", async () => {
    vi.mocked(apiClient.listDomains).mockResolvedValue({
      ...DOMAINS,
      domains: DOMAINS.domains.filter((domain) => domain.id !== "dom-eng"),
    });
    renderDetail("page");
    await screen.findByTestId("pending-domain-select");
    await waitFor(() => {
      expect(selectionItem("已删除的知识域")).toBeTruthy();
    });
    expect(screen.queryByTitle("dom-eng")).toBeNull();
  });
});
