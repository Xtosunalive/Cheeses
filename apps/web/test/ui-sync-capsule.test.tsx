import { SyncStatusCapsule } from "@/components/shell/SyncStatusCapsule";
// @vitest-environment happy-dom
import { BlacklistManageModal } from "@/features/documents/BlacklistManageModal";
import { apiClient } from "@/lib/api-client";
import type { SystemStatusResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildSettings,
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
    getSystemStatus: vi.fn(),
    scanLibrary: vi.fn(),
    rebuildIndex: vi.fn(),
    getSettings: vi.fn(),
    addIgnorePath: vi.fn(),
    removeIgnorePath: vi.fn(),
    updateWatcherEnabled: vi.fn(),
  },
}));

const STATUS_OK: SystemStatusResponse = {
  library_name: "demo-vault",
  ontology_version: 2,
  last_synced_at: "2026-12-03T10:00:00Z",
  watcher_enabled: true,
  git_available: false,
  counts: {
    docs: 5,
    drifted_docs: 1,
    concepts: 3,
    pending_concepts: 1,
    invalid_concepts: 0,
    relations: 2,
  },
  recent_sync_events: [
    {
      id: 7,
      trigger: "watcher",
      started_at: "2026-12-03T10:00:00Z",
      duration_ms: 420,
      status: "ok",
      summary: "自动同步：更新 1 篇文档，新增 1 条待确认概念",
    },
    {
      id: 6,
      trigger: "boot",
      started_at: "2026-12-03T08:00:00Z",
      duration_ms: 1500,
      status: "error",
      summary: "启动同步失败：ontology.yaml 规范版本不受支持",
    },
  ],
  load_error: null,
};

function CapsuleHarness() {
  return (
    <QueryClientProvider client={createInteractiveQueryClient()}>
      <SyncStatusCapsule />
    </QueryClientProvider>
  );
}

describe("SPEC sync status capsule (剧本 8 ③：顶栏同步胶囊)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getSystemStatus).mockReset();
    vi.mocked(apiClient.getSystemStatus).mockResolvedValue(STATUS_OK);
    vi.mocked(apiClient.scanLibrary).mockReset();
    vi.mocked(apiClient.scanLibrary).mockResolvedValue({
      scanned_docs: 5,
      drifted_count: 0,
      auto_removed_docs: [],
      auto_removed_concepts: [],
      auto_moved_docs: [],
      auto_cleaned_relations: [],
      invalid_concepts: [],
      pending_count: 1,
    });
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("trigger shows watcher status copy and expands the sync log with trigger/time/duration/status badges", async () => {
    const user = userEvent.setup();
    render(<CapsuleHarness />);

    const trigger = await screen.findByTestId("sync-capsule-trigger");
    await waitFor(() => expect(trigger.textContent).toContain("自动同步中"));

    await user.click(trigger);

    const capsule = await screen.findByTestId("sync-capsule");
    expect(capsule).not.toBeNull();
    expect(capsule.textContent).toContain("实时监听已开启");
    // 概览行展示 last_synced_at（本地时区渲染，断言用同一转换）
    const lastDate = new Date(STATUS_OK.last_synced_at ?? "2026-12-03T10:00:00Z");
    const pad = (n: number) => String(n).padStart(2, "0");
    expect(capsule.textContent).toContain(
      `${lastDate.getFullYear()}-${pad(lastDate.getMonth() + 1)}-${pad(lastDate.getDate())}`,
    );
    const clock = `${pad(lastDate.getHours())}:${pad(lastDate.getMinutes())}:${pad(lastDate.getSeconds())}`;
    expect(capsule.textContent).toContain(clock);
    expect(capsule.textContent).toContain("420 ms");

    // trigger 中文映射：boot=启动同步、watcher=自动同步；status 徽标（成功/失败并存）
    const logItems = screen.getAllByTestId("sync-log-item");
    expect(logItems.length).toBe(2);
    expect(logItems[0]!.textContent).toContain("自动同步");
    expect(logItems[0]!.textContent).toContain("更新 1 篇文档");
    expect(logItems[1]!.textContent).toContain("启动同步");
    expect(logItems[1]!.textContent).toContain("启动同步失败");

    // 维护操作入口齐备（撤除顶栏手动按钮后收口于此）
    expect(screen.getByTestId("action-calibrate")).not.toBeNull();
    expect(screen.getByTestId("action-open-blacklist")).not.toBeNull();
    expect(screen.getByTestId("action-rebuild-index")).not.toBeNull();
  });

  it("立即校准 posts /api/library/scan; paused watcher flips the copy to 监听已暂停", async () => {
    const user = userEvent.setup();
    const paused = { ...STATUS_OK, watcher_enabled: false };
    vi.mocked(apiClient.getSystemStatus).mockResolvedValue(paused);
    render(<CapsuleHarness />);

    const trigger = await screen.findByTestId("sync-capsule-trigger");
    expect(trigger.textContent).toContain("监听已暂停");

    await user.click(trigger);
    await user.click(await screen.findByTestId("action-calibrate"));

    await waitFor(() => expect(apiClient.scanLibrary).toHaveBeenCalledTimes(1));
  });
});

describe("SPEC directory blacklist manage modal (剧本 8 ②：目录黑名单管理)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.getSettings).mockReset();
    vi.mocked(apiClient.getSettings).mockResolvedValue(
      buildSettings({
        ignorePaths: [
          { source_root: "default", path_prefix: "archive/", added_at: "2026-12-03T08:00:00Z" },
        ],
      }),
    );
    vi.mocked(apiClient.addIgnorePath).mockReset();
    vi.mocked(apiClient.addIgnorePath).mockResolvedValue({
      ignore_paths: [{ source_root: "default", path_prefix: "archive/" }],
    });
    vi.mocked(apiClient.removeIgnorePath).mockReset();
    vi.mocked(apiClient.removeIgnorePath).mockResolvedValue({
      ignore_paths: [],
      restored_docs_count: 3,
    });
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("lists ignore_paths with 移出 row actions and adds a new prefix via the disabled default source_root", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <BlacklistManageModal open onClose={() => undefined} />
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId("blacklist-modal")).not.toBeNull();

    const removeBtn = await screen.findByTestId("blacklist-remove-archive/");
    expect(removeBtn).not.toBeNull();

    const input = screen.getByTestId("blacklist-input");
    await user.type(input, "drafts/");
    await user.click(screen.getByTestId("blacklist-add"));

    await waitFor(() => expect(apiClient.addIgnorePath).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.addIgnorePath).mock.calls[0]?.[0]).toEqual({
      source_root: "default",
      path_prefix: "drafts/",
    });

    // source_root 固定 default（Select 禁用）
    const rootSelect = screen.getByTestId("blacklist-source-root");
    expect(rootSelect.className).toContain("ant-select-disabled");
  });

  it("移出 posts DELETE and reports restored docs count semantics through the response", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={createInteractiveQueryClient()}>
        <BlacklistManageModal open onClose={() => undefined} />
      </QueryClientProvider>,
    );

    const removeBtn = await screen.findByTestId("blacklist-remove-archive/");
    await user.click(removeBtn);

    await waitFor(() => expect(apiClient.removeIgnorePath).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.removeIgnorePath).mock.calls[0]?.[0]).toEqual({
      source_root: "default",
      path_prefix: "archive/",
    });
  });
});
