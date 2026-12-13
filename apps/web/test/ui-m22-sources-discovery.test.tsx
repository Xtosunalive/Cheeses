// @vitest-environment happy-dom
import { DocumentDetailHeaderBar } from "@/features/sources/DocumentDetailHeaderBar";
import { DocumentTreeRows } from "@/features/sources/DocumentTreeRows";
import { DocumentsInboxOverview } from "@/features/sources/DocumentsInboxOverview";
import { apiClient } from "@/lib/api-client";
import { ToastApiBinding } from "@/lib/toast";
import type { DiscoveryJob, DocumentListItem, DocumentTreeNode } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
    getLatestDiscoveryJob: vi.fn(),
    startDiscoveryJob: vi.fn(),
    runAiDiscovery: vi.fn(),
    acknowledgeDocument: vi.fn(),
  },
}));

const BASE_DOC: DocumentListItem = {
  id: "doc-1",
  relative_path: "architecture/write-queue.md",
  title: "服务端写通道与串行队列",
  content_hash: "h1",
  acknowledged_hash: "h1",
  status: "synced",
  source_root: "default",
  mount_status: "mounted",
  excluded_by_blacklist: false,
  ingested_at: "2026-12-08T10:00:00.000Z",
  acknowledged_at: "2026-12-08T10:00:00.000Z",
  concepts_count: 1,
  pending_count: 0,
};

const RUNNING_JOB: DiscoveryJob = {
  job_id: "job-running-1",
  run_id: null,
  scope: "incremental_authorized",
  document_id: null,
  status: "running",
  phase: "extracting",
  total_docs: 12,
  committed_docs: 7,
  failed_docs: 0,
  cached_chunks: 10,
  total_chunks: 18,
  pending_concepts_added: 2,
  clusters_added: 0,
  pending_relations_added: 0,
  pii_redacted_count: 0,
  pii_skipped_count: 0,
  filtered_hallucination_count: 0,
  incomplete_batches: 0,
  doc_errors: [],
  error_message: null,
  started_at: "2026-12-08T14:20:00.000Z",
  updated_at: "2026-12-08T14:22:00.000Z",
  finished_at: null,
};

function mount(node: React.ReactNode) {
  return render(
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>{node}</QueryClientProvider>
    </AntApp>,
  );
}

describe("v3.0 M22 方案 1B「数据源」统一 AI 发现入口与文件级失败态", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getLatestDiscoveryJob).mockReset();
    vi.mocked(apiClient.getLatestDiscoveryJob).mockResolvedValue({ job: null });
    vi.mocked(apiClient.startDiscoveryJob).mockReset();
    vi.mocked(apiClient.startDiscoveryJob).mockResolvedValue({ job: RUNNING_JOB });
    vi.mocked(apiClient.runAiDiscovery).mockReset();
    vi.mocked(apiClient.runAiDiscovery).mockResolvedValue({
      run_id: "run-doc-1",
      status: "completed",
      processed_docs: 1,
      pending_concepts_added: 2,
      clusters_added: 0,
      pending_relations_added: 0,
      pii_redacted_count: 0,
      pii_skipped_count: 0,
      filtered_hallucination_count: 0,
    });
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("floats discovery-failed docs to top of inbox queue, triggers single-doc retry, and starts batch async job with lightweight progress", async () => {
    const user = userEvent.setup();
    const failedDoc: DocumentListItem = {
      ...BASE_DOC,
      discovery_error: "模型请求超时",
      discovery_error_at: "2026-12-08T14:15:00.000Z",
    };
    const unextractedDoc: DocumentListItem = {
      ...BASE_DOC,
      id: "doc-2",
      relative_path: "product-specs/release.md",
      title: "发布清单",
      concepts_count: 0,
    };

    mount(
      <DocumentsInboxOverview
        items={[unextractedDoc, failedDoc]}
        total={2}
        isLoading={false}
        onSelectDocument={() => undefined}
      />,
    );

    const rows = await screen.findAllByTestId("inbox-row");
    expect(rows[0]?.getAttribute("data-inbox-kind")).toBe("discovery_failed");
    expect(rows[0]?.textContent).toContain("AI 发现失败：模型请求超时");

    // 单篇原地重试
    await user.click(screen.getByTestId("inbox-action-discovery_failed-doc-1"));
    await waitFor(() =>
      expect(apiClient.runAiDiscovery).toHaveBeenCalledWith({
        scope: "document",
        document_id: "doc-1",
      }),
    );

    // 统一批量 AI 发现按钮 → 启动异步作业并切轻量化「发现中 7/12」
    const batchBtn = screen.getByTestId("btn-batch-ai-discovery");
    expect(batchBtn.textContent).toBe("AI 发现");
    await user.click(batchBtn);

    await waitFor(() =>
      expect(apiClient.startDiscoveryJob).toHaveBeenCalledWith({
        scope: "incremental_authorized",
      }),
    );
    await waitFor(() => expect(batchBtn.textContent).toContain("发现中 7/12"));
  });

  it("leaves the queue area empty when nothing is pending: no done-copy block, no rows", async () => {
    mount(
      <DocumentsInboxOverview
        items={[BASE_DOC]}
        total={1}
        isLoading={false}
        onSelectDocument={() => undefined}
      />,
    );

    expect(await screen.findByText("待处理队列")).toBeTruthy();
    expect(screen.queryAllByTestId("inbox-row")).toHaveLength(0);
    expect(screen.queryByTestId("inbox-empty")).toBeNull();
    expect(screen.queryByText("所有文档已同步并完成概念提炼")).toBeNull();
    expect(screen.queryByText(/在 Obsidian 中修改或新增笔记后/)).toBeNull();
  });

  it("renders 8px red dot on failed tree file nodes and single-line retry banner in document detail header", async () => {
    const user = userEvent.setup();
    const tree: DocumentTreeNode[] = [
      {
        kind: "file",
        name: "write-queue.md",
        path: "architecture/write-queue.md",
        document_id: "doc-1",
        status: "synced",
        discovery_error: "模型请求超时",
      },
    ];
    const onRetry = vi.fn();
    const onOpenLogs = vi.fn();

    mount(
      <>
        <DocumentTreeRows
          nodes={tree}
          selectedDirPath={null}
          openDirs={{}}
          isExcluding={false}
          onToggleDir={() => undefined}
          onSelectDir={() => undefined}
          onSelectDocument={() => undefined}
          onExcludeDir={() => undefined}
          onDirDragStart={() => undefined}
          onDirDragEnd={() => undefined}
        />
        <DocumentDetailHeaderBar
          docTitle="服务端写通道与串行队列"
          docStatus="synced"
          discoveryError="模型请求超时"
          onRetryDiscovery={onRetry}
          onOpenLogs={onOpenLogs}
          onDismissActionError={() => undefined}
          onAcknowledge={() => undefined}
          isAcknowledging={false}
          onOpenCertifiedConcept={() => undefined}
        />
      </>,
    );

    expect(screen.getByTestId("doc-tree-discovery-failed-dot")).not.toBeNull();
    const banner = screen.getByTestId("document-discovery-failed-banner");
    expect(banner.textContent).toContain("上次 AI 发现失败：模型请求超时");

    await user.click(screen.getByTestId("btn-retry-document-discovery"));
    expect(onRetry).toHaveBeenCalledTimes(1);
    await user.click(screen.getByTestId("btn-goto-discovery-logs"));
    expect(onOpenLogs).toHaveBeenCalledTimes(1);
  });
});
