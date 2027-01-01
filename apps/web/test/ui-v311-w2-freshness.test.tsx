// @vitest-environment happy-dom
import { EvidenceSection } from "@/features/glossary/ConceptEvidenceSection";
import { EvidenceDriftDiffBox } from "@/features/glossary/EvidenceDriftDiffBox";
import { FreshnessDot } from "@/features/glossary/FreshnessDot";
import * as freshnessApi from "@/lib/api-client-freshness";
import type {
  ConceptDetailResponse,
  EvidenceDocumentGroup,
  EvidenceWithStatus,
} from "@cheeses/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App as AntdApp } from "antd";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderWithProviders(ui: ReactNode) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <AntdApp>{ui}</AntdApp>
    </QueryClientProvider>,
  );
}

const BASE_CONCEPT: ConceptDetailResponse["concept"] = {
  id: "concept-1",
  name: "串行写队列",
  aliases: [],
  summary: "正式知识落盘经单一串行队列原子执行。",
  key_points: ["原子落盘"],
  tags: [],
  domain_ids: ["dom-1"],
  certification: "certified",
  lifecycle: "active",
  format_status: "valid",
  ontology_version: 1,
  note_path: "ontology/concepts/concept-1.md",
  properties: {},
  evidence: [],
};

describe("v3.11 W2 FreshnessDot & EvidenceDriftDiffBox", () => {
  it("renders nothing for fresh or undefined status (zero noise), and renders dot for changed/deleted", () => {
    const { container, rerender } = renderWithProviders(<FreshnessDot freshness="fresh" />);
    expect(container.querySelector('[data-testid="concept-freshness-dot"]')).toBeNull();

    rerender(
      <AntdApp>
        <FreshnessDot freshness={undefined} />
      </AntdApp>,
    );
    expect(container.querySelector('[data-testid="concept-freshness-dot"]')).toBeNull();

    rerender(
      <AntdApp>
        <FreshnessDot freshness="source_changed" showLabel />
      </AntdApp>,
    );
    expect(screen.getByTestId("concept-freshness-dot").getAttribute("data-freshness")).toBe(
      "source_changed",
    );
    expect(screen.getByText("来源已变更")).toBeTruthy();

    rerender(
      <AntdApp>
        <FreshnessDot freshness="source_deleted" showLabel />
      </AntdApp>,
    );
    expect(screen.getByTestId("concept-freshness-dot").getAttribute("data-freshness")).toBe(
      "source_deleted",
    );
    expect(screen.getByText("来源已删除")).toBeTruthy();
  });

  it("shows side-by-side stored/current excerpt and invokes refreshConceptEvidence; retains state on failure", async () => {
    const refreshSpy = vi
      .spyOn(freshnessApi, "refreshConceptEvidence")
      .mockRejectedValueOnce(new Error("网络异常"))
      .mockResolvedValueOnce({
        concept: BASE_CONCEPT,
        file_sha256: "sha-new",
        ontology_version: 2,
      });

    const ev: EvidenceWithStatus = {
      document_id: "doc-1",
      relative_path: "queue.md",
      content_hash: "old-hash",
      locator: "L3",
      excerpt: "旧摘录内容",
      source_exists: true,
      freshness: "source_changed",
      drift_diff: {
        document_id: "doc-1",
        relative_path: "queue.md",
        locator: "L3",
        status: "source_changed",
        stored_excerpt: "旧摘录内容",
        current_excerpt: "新原文内容",
        current_locator: "L5",
        current_content_hash: "new-hash",
      },
    };

    renderWithProviders(
      <EvidenceDriftDiffBox
        evidence={ev}
        context={{
          conceptId: BASE_CONCEPT.id,
          fileSha256: "sha-1",
          concept: BASE_CONCEPT,
        }}
      />,
    );

    expect(screen.getByTestId("evidence-drift-stored").textContent).toBe("旧摘录内容");
    expect(screen.getByTestId("evidence-drift-current").textContent).toBe("新原文内容");

    // 1. Failure preserves diff box in place
    fireEvent.click(screen.getByTestId("btn-sync-evidence"));
    await waitFor(() => expect(refreshSpy).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId("btn-sync-evidence").className).not.toContain("ant-btn-loading"),
    );
    expect(screen.getByTestId("evidence-drift-diff-box")).toBeTruthy();

    // 2. Retry succeeds with shifted new_locator + expected_source_content_hash payload
    fireEvent.click(screen.getByTestId("btn-sync-evidence"));
    await waitFor(() => expect(refreshSpy).toHaveBeenCalledTimes(2));
    expect(refreshSpy).toHaveBeenLastCalledWith("concept-1", {
      document_id: "doc-1",
      locator: "L3",
      new_locator: "L5",
      expected_file_sha256: "sha-1",
      expected_source_content_hash: "new-hash",
    });
  });

  it("blocks generation and sync when the current target cannot be uniquely anchored", async () => {
    const { v38ApiClient } = await import("@/lib/api-client-v38");
    const generateSpy = vi.spyOn(v38ApiClient, "generateDocumentSummaryAtLine");
    const refreshSpy = vi.spyOn(freshnessApi, "refreshConceptEvidence");
    const ev: EvidenceWithStatus = {
      document_id: "doc-1",
      relative_path: "queue.md",
      content_hash: "old-hash",
      locator: "L3",
      excerpt: "旧摘录内容",
      source_exists: true,
      freshness: "source_changed",
      drift_diff: {
        document_id: "doc-1",
        relative_path: "queue.md",
        locator: "L3",
        status: "source_changed",
        stored_excerpt: "旧摘录内容",
        current_excerpt: null,
        current_locator: null,
        current_content_hash: "new-hash",
      },
    };

    renderWithProviders(
      <EvidenceDriftDiffBox
        evidence={ev}
        context={{
          conceptId: BASE_CONCEPT.id,
          fileSha256: "sha-1",
          concept: BASE_CONCEPT,
        }}
      />,
    );

    expect(screen.getByTestId("btn-regenerate-summary-from-drift")).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByTestId("btn-sync-evidence")).toHaveProperty("disabled", true);
    expect(screen.getByTestId("evidence-drift-current").textContent).toContain("原文无法唯一匹配");
    expect(generateSpy).not.toHaveBeenCalled();
    expect(refreshSpy).not.toHaveBeenCalled();
  });

  it("handles 202 proposal queued when applying suggested summary and guards unsaved draft before sync (P2-01 / P2-02)", async () => {
    const { apiClient } = await import("@/lib/api-client");
    const { v38ApiClient } = await import("@/lib/api-client-v38");
    vi.spyOn(v38ApiClient, "generateDocumentSummaryAtLine").mockResolvedValueOnce({
      passage_id: "p-1",
      document_id: "doc-1",
      relative_path: "queue.md",
      start_line: 3,
      end_line: 3,
      content_hash: "new-hash",
      passage_hash: "ph-1",
      status: "ready",
      l0: "新的建议简介草稿",
      l1_facts: [],
      citations: [],
    });
    const updateSpy = vi.spyOn(apiClient, "updateConcept").mockResolvedValueOnce({
      queued: true,
      proposal: { id: "prop-1" },
    } as never);
    const refreshSpy = vi.spyOn(freshnessApi, "refreshConceptEvidence");

    const ev: EvidenceWithStatus = {
      document_id: "doc-1",
      relative_path: "queue.md",
      content_hash: "old-hash",
      locator: "L3",
      excerpt: "旧摘录内容",
      source_exists: true,
      freshness: "source_changed",
      drift_diff: {
        document_id: "doc-1",
        relative_path: "queue.md",
        locator: "L3",
        status: "source_changed",
        stored_excerpt: "旧摘录内容",
        current_excerpt: "新原文内容",
        current_locator: "L3",
        current_content_hash: "new-hash",
      },
    };

    renderWithProviders(
      <EvidenceDriftDiffBox
        evidence={ev}
        context={{
          conceptId: BASE_CONCEPT.id,
          fileSha256: "sha-1",
          concept: BASE_CONCEPT,
        }}
      />,
    );

    // Generate suggested summary draft
    fireEvent.click(screen.getByTestId("btn-regenerate-summary-from-drift"));
    await waitFor(() => expect(screen.getByTestId("suggested-summary-draft")).toBeTruthy());

    // Clicking sync while draft exists opens confirmation instead of silently dropping draft
    fireEvent.click(screen.getByTestId("btn-sync-evidence"));
    expect(refreshSpy).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getAllByText("放弃未保存的建议简介？").length).toBeGreaterThan(0),
    );
    const cancelButtons = screen.getAllByRole("button", { name: "取 消" });
    fireEvent.click(cancelButtons[cancelButtons.length - 1]!);
    expect(screen.getByTestId("suggested-summary-draft")).toBeTruthy();

    // Clicking regenerate while edited draft exists asks for confirmation and preserves draft on cancel
    const draftTextarea = screen.getByLabelText("建议简介");
    fireEvent.change(draftTextarea, { target: { value: "人工精修后的简介" } });
    fireEvent.click(screen.getByTestId("btn-regenerate-summary-from-drift"));
    await waitFor(() =>
      expect(screen.getAllByText("覆盖当前建议简介草稿？").length).toBeGreaterThan(0),
    );
    const regenCancels = screen.getAllByRole("button", { name: "取 消" });
    fireEvent.click(regenCancels[regenCancels.length - 1]!);
    expect((screen.getByLabelText("建议简介") as HTMLTextAreaElement).value).toBe(
      "人工精修后的简介",
    );

    // Applying summary receiving 202 queued shows approval notice instead of "已更新简介"
    fireEvent.click(screen.getByTestId("btn-apply-suggested-summary"));
    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText("已提交变更申请，等待域维护者审批")).toBeTruthy());
  });

  it("distinguishes 422 locator collision, 409 source hash conflict, and 409 concept file conflict (P2-01)", async () => {
    const { ApiClientError } = await import("@/lib/api-client-core");
    const onConflict = vi.fn();
    vi.spyOn(freshnessApi, "refreshConceptEvidence")
      .mockRejectedValueOnce(
        new ApiClientError(422, "VALIDATION_ERROR", "目标定位冲突", {
          details: [{ field: "new_locator", message: "冲突" }],
        }),
      )
      .mockRejectedValueOnce(
        new ApiClientError(409, "CONFLICT_DISK_MODIFIED", "来源文档已再次更新", {
          details: [{ field: "expected_source_content_hash", message: "来源哈希变化" }],
        }),
      )
      .mockRejectedValueOnce(new ApiClientError(409, "CONFLICT_DISK_MODIFIED", "概念文件外部修改"));

    const ev: EvidenceWithStatus = {
      document_id: "doc-1",
      relative_path: "queue.md",
      content_hash: "old-hash",
      locator: "L3",
      excerpt: "旧摘录内容",
      source_exists: true,
      freshness: "source_changed",
      drift_diff: {
        document_id: "doc-1",
        relative_path: "queue.md",
        locator: "L3",
        status: "source_changed",
        stored_excerpt: "旧摘录内容",
        current_excerpt: "新原文内容",
        current_locator: "L3",
        current_content_hash: "new-hash",
      },
    };

    renderWithProviders(
      <EvidenceDriftDiffBox
        evidence={ev}
        context={{
          conceptId: BASE_CONCEPT.id,
          fileSha256: "sha-1",
          concept: BASE_CONCEPT,
          onConflict,
        }}
      />,
    );

    fireEvent.click(screen.getByTestId("btn-sync-evidence"));
    await waitFor(() =>
      expect(screen.getByTestId("btn-sync-evidence").className).not.toContain("ant-btn-loading"),
    );
    expect(onConflict).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("btn-sync-evidence"));
    await waitFor(() =>
      expect(screen.getByTestId("btn-sync-evidence").className).not.toContain("ant-btn-loading"),
    );
    expect(onConflict).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("btn-sync-evidence"));
    await waitFor(() => expect(onConflict).toHaveBeenCalledTimes(1));
  });

  it("renders source_deleted guidance with edit entry and hides sync button", () => {
    const onEnterEdit = vi.fn();
    const ev: EvidenceWithStatus = {
      document_id: "doc-2",
      relative_path: "deleted.md",
      content_hash: "old-hash",
      locator: "L1",
      excerpt: "已删除文档内容",
      source_exists: false,
      freshness: "source_deleted",
    };

    renderWithProviders(
      <EvidenceDriftDiffBox
        evidence={ev}
        context={{
          conceptId: BASE_CONCEPT.id,
          fileSha256: "sha-1",
          concept: BASE_CONCEPT,
          onEnterEdit,
        }}
      />,
    );

    expect(screen.getByTestId("evidence-source-deleted-box")).toBeTruthy();
    expect(screen.queryByTestId("btn-sync-evidence")).toBeNull();
    fireEvent.click(screen.getByTestId("btn-enter-edit-remove-deleted"));
    expect(onEnterEdit).toHaveBeenCalledTimes(1);
  });

  it("renders Chinese label without duplicate raw action code in ConceptRecordsTab for concept.evidence.refresh (P2-03)", async () => {
    const { ConceptRecordsTab } = await import("@/features/glossary/ConceptRecordsTab");
    const { apiClient } = await import("@/lib/api-client");

    vi.spyOn(apiClient, "getConceptActivity").mockResolvedValueOnce({
      concept_id: BASE_CONCEPT.id,
      events: [
        {
          event_id: "ev-1",
          target_kind: "concept",
          target_id: BASE_CONCEPT.id,
          event_type: "concept.evidence.refresh",
          actor_user_id: "local-owner",
          actor_display: "Owner",
          summary: "同步来源引用",
          payload: {},
          created_at: "2026-12-26T10:00:00.000Z",
        },
        {
          event_id: "ev-2",
          target_kind: "concept",
          target_id: BASE_CONCEPT.id,
          event_type: "concept.evidence_refresh",
          actor_user_id: "local-owner",
          actor_display: "Owner",
          summary: "concept.evidence_refresh",
          payload: {},
          created_at: "2026-12-26T09:00:00.000Z",
        },
      ],
    } as never);
    vi.spyOn(apiClient, "getConceptObservability").mockResolvedValueOnce({
      concept_id: BASE_CONCEPT.id,
      drift_status: "synced",
      pii_tagged: false,
      mcp_accessible: true,
      reference_count: 1,
      relation_count: 0,
    } as never);

    renderWithProviders(<ConceptRecordsTab conceptId={BASE_CONCEPT.id} />);
    await waitFor(() => expect(screen.getByTestId("concept-activity-tab")).toBeTruthy());
    const tabText = screen.getByTestId("concept-activity-tab").textContent ?? "";
    expect(tabText).toContain("同步来源引用");
    expect(tabText).not.toContain("concept.evidence.refresh");
    expect(tabText).not.toContain("concept.evidence_refresh");
  });
});

describe("evidence groups holding a changed source (#319)", () => {
  function makeGroup(
    index: number,
    freshness: EvidenceWithStatus["freshness"] = "fresh",
  ): EvidenceDocumentGroup {
    return {
      document_id: `doc-${index}`,
      relative_path: `src-${index}.md`,
      source_exists: true,
      source_status: "synced",
      can_open_source: true,
      items: [
        {
          document_id: `doc-${index}`,
          relative_path: `src-${index}.md`,
          content_hash: "sha256:old",
          locator: "L1",
          excerpt: `第 ${index} 篇的引用句。`,
          source_exists: true,
          source_status: "synced",
          freshness,
          ...(freshness === "source_changed"
            ? {
                drift_diff: {
                  document_id: `doc-${index}`,
                  relative_path: `src-${index}.md`,
                  locator: "L1",
                  status: "source_changed" as const,
                  stored_excerpt: `第 ${index} 篇的引用句。`,
                  current_excerpt: null,
                  current_locator: null,
                  current_content_hash: "sha256:new",
                },
              }
            : {}),
        },
      ],
    };
  }

  function renderGroups(groups: EvidenceDocumentGroup[]) {
    renderWithProviders(
      <EvidenceSection
        evidence={groups.flatMap((group) => group.items)}
        evidenceByDocument={groups}
        allSourcesRemoved={false}
        onOpenDocument={vi.fn()}
        freshnessContext={{
          conceptId: BASE_CONCEPT.id,
          fileSha256: "sha-1",
          concept: BASE_CONCEPT,
        }}
      />,
    );
    return screen.getAllByTestId("evidence-document-group").map((header) => ({
      header,
      active: Boolean(
        header.closest(".ant-collapse-item")?.classList.contains("ant-collapse-item-active"),
      ),
    }));
  }

  it("expands a changed-source group beyond the first two and marks its header", () => {
    const groups = renderGroups([
      makeGroup(1),
      makeGroup(2),
      makeGroup(3),
      makeGroup(4, "source_changed"),
    ]);

    expect(groups.map((group) => group.active)).toEqual([true, true, false, true]);
    // 折叠面板内容未渲染：展开的分组才把引用行与对比卡挂进 DOM
    expect(screen.getAllByTestId("concept-evidence-item")).toHaveLength(3);
    expect(screen.getByTestId("evidence-drift-diff-box")).toBeTruthy();
    expect(screen.getAllByTestId("evidence-group-freshness-dot")).toHaveLength(1);
    expect(groups[3]?.header.contains(screen.getByTestId("evidence-group-freshness-dot"))).toBe(
      true,
    );
    expect(within(groups[3]?.header as HTMLElement).getByText("来源已变更")).toBeTruthy();
    expect(groups[0]?.header.textContent).not.toContain("来源已变更");
  });

  it("keeps the first-two default and shows no marker when every source is fresh", () => {
    const groups = renderGroups([makeGroup(1), makeGroup(2), makeGroup(3), makeGroup(4)]);

    expect(groups.map((group) => group.active)).toEqual([true, true, false, false]);
    expect(screen.getAllByTestId("concept-evidence-item")).toHaveLength(2);
    expect(screen.queryByTestId("evidence-group-freshness-dot")).toBeNull();
    expect(screen.queryByTestId("evidence-drift-diff-box")).toBeNull();
  });
});

describe("re-anchoring unresolved source_changed evidence (#325)", () => {
  const UNRESOLVED_EV: EvidenceWithStatus = {
    document_id: "doc-1",
    relative_path: "tower.md",
    content_hash: "old-hash",
    locator: "L3",
    excerpt: "旧的进度控制塔说明",
    source_exists: true,
    can_open_source: true,
    freshness: "source_changed",
    drift_diff: {
      document_id: "doc-1",
      relative_path: "tower.md",
      locator: "L3",
      status: "source_changed",
      stored_excerpt: "旧的进度控制塔说明",
      current_excerpt: null,
      current_locator: null,
      current_content_hash: "new-hash",
    },
  };

  it("picks a new source line in place, enables sync & summary generation, and submits new_locator", async () => {
    const { apiClient } = await import("@/lib/api-client");
    const docSpy = vi.spyOn(apiClient, "getDocumentDetail").mockResolvedValueOnce({
      document: {
        id: "doc-1",
        relative_path: "tower.md",
        title: "设计进度控制塔",
        content_hash: "fresh-doc-hash",
      },
      content_markdown: "# 标题\n\n旧位置空改\n改写后的进度控制塔定义\n其他无关段落",
    } as never);
    const refreshSpy = vi.spyOn(freshnessApi, "refreshConceptEvidence").mockResolvedValueOnce({
      concept: BASE_CONCEPT,
      file_sha256: "sha-new",
      ontology_version: 2,
    });
    const onOpenSource = vi.fn();
    const onEnterEdit = vi.fn();

    renderWithProviders(
      <EvidenceDriftDiffBox
        evidence={UNRESOLVED_EV}
        onOpenSource={onOpenSource}
        context={{
          conceptId: BASE_CONCEPT.id,
          fileSha256: "sha-1",
          concept: BASE_CONCEPT,
          onEnterEdit,
        }}
      />,
    );

    // 未点「重新定位」前零请求，快捷入口可用
    expect(docSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("btn-open-drift-source"));
    expect(onOpenSource).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("btn-enter-edit-from-drift"));
    expect(onEnterEdit).toHaveBeenCalledTimes(1);

    // 打开重定位弹窗并检索行
    fireEvent.click(screen.getByTestId("btn-reanchor-evidence"));
    await waitFor(() => expect(docSpy).toHaveBeenCalledWith("doc-1"));
    await screen.findByTestId("evidence-line-picker-list");
    expect(screen.getByTestId("evidence-line-option-L3").textContent).toContain("原行");

    fireEvent.change(screen.getByTestId("evidence-line-picker-search"), {
      target: { value: "控制塔定义" },
    });
    expect(screen.queryByTestId("evidence-line-option-L1")).toBeNull();
    fireEvent.click(screen.getByTestId("evidence-line-option-L4"));

    // 选中后右侧立即预览该行原文，同步与重新生成按钮均亮起
    await waitFor(() =>
      expect(screen.getByTestId("evidence-drift-current").textContent).toBe(
        "改写后的进度控制塔定义",
      ),
    );
    expect(screen.getByTestId("btn-sync-evidence")).toHaveProperty("disabled", false);
    expect(screen.getByTestId("btn-regenerate-summary-from-drift")).toHaveProperty(
      "disabled",
      false,
    );

    // 提交同步引用时带上 new_locator 与最新文档哈希
    fireEvent.click(screen.getByTestId("btn-sync-evidence"));
    await waitFor(() => expect(refreshSpy).toHaveBeenCalledTimes(1));
    expect(refreshSpy).toHaveBeenCalledWith("concept-1", {
      document_id: "doc-1",
      locator: "L3",
      new_locator: "L4",
      expected_file_sha256: "sha-1",
      expected_source_content_hash: "fresh-doc-hash",
    });
  });

  it("hides re-anchor and open-source actions for restricted sources without calling getDocumentDetail", async () => {
    const { apiClient } = await import("@/lib/api-client");
    const docSpy = vi.spyOn(apiClient, "getDocumentDetail");
    renderWithProviders(
      <EvidenceDriftDiffBox
        evidence={{ ...UNRESOLVED_EV, can_open_source: false }}
        context={{
          conceptId: BASE_CONCEPT.id,
          fileSha256: "sha-1",
          concept: BASE_CONCEPT,
          onEnterEdit: vi.fn(),
        }}
      />,
    );

    expect(screen.queryByTestId("btn-reanchor-evidence")).toBeNull();
    expect(screen.queryByTestId("btn-open-drift-source")).toBeNull();
    expect(screen.getByTestId("btn-enter-edit-from-drift")).toBeTruthy();
    expect(docSpy).not.toHaveBeenCalled();
  });

  it("shows honest error and retry inside the line picker modal when loading source fails", async () => {
    const { apiClient } = await import("@/lib/api-client");
    const docSpy = vi
      .spyOn(apiClient, "getDocumentDetail")
      .mockRejectedValueOnce(new Error("读取失败"))
      .mockResolvedValueOnce({
        document: {
          id: "doc-1",
          relative_path: "tower.md",
          title: "设计进度控制塔",
          content_hash: "fresh-doc-hash",
        },
        content_markdown: "恢复后的正文行",
      } as never);

    renderWithProviders(
      <EvidenceDriftDiffBox
        evidence={UNRESOLVED_EV}
        context={{
          conceptId: BASE_CONCEPT.id,
          fileSha256: "sha-1",
          concept: BASE_CONCEPT,
        }}
      />,
    );

    fireEvent.click(screen.getByTestId("btn-reanchor-evidence"));
    const errBox = await screen.findByTestId("evidence-line-picker-error");
    fireEvent.click(within(errBox).getByRole("button"));
    await screen.findByTestId("evidence-line-option-L1");
    expect(docSpy).toHaveBeenCalledTimes(2);
  });
});
