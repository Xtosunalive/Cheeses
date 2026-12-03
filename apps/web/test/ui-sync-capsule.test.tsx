// @vitest-environment happy-dom
import { AppSideNav } from "@/components/shell/AppSideNav";
import { SyncStatusCapsule } from "@/components/shell/SyncStatusCapsule";
import { apiClient } from "@/lib/api-client";
import type { SystemStatusResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
    getSystemStatus: vi.fn(),
    scanLibrary: vi.fn(),
    rebuildIndex: vi.fn(),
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

  it("trigger shows watcher status copy, expands sync logs, and omits retired blacklist modal entry (ADR-044)", async () => {
    const user = userEvent.setup();
    render(<CapsuleHarness />);

    const trigger = await screen.findByTestId("sync-capsule-trigger");
    await waitFor(() => expect(trigger.textContent).toContain("自动同步中"));

    await user.click(trigger);

    const capsule = await screen.findByTestId("sync-capsule");
    expect(capsule).not.toBeNull();
    expect(capsule.textContent).toContain("实时监听已开启");
    const lastDate = new Date(STATUS_OK.last_synced_at ?? "2026-12-03T10:00:00Z");
    const pad = (n: number) => String(n).padStart(2, "0");
    expect(capsule.textContent).toContain(
      `${lastDate.getFullYear()}-${pad(lastDate.getMonth() + 1)}-${pad(lastDate.getDate())}`,
    );
    const clock = `${pad(lastDate.getHours())}:${pad(lastDate.getMinutes())}:${pad(lastDate.getSeconds())}`;
    expect(capsule.textContent).toContain(clock);
    expect(capsule.textContent).toContain("420 ms");

    const logItems = screen.getAllByTestId("sync-log-item");
    expect(logItems.length).toBe(2);
    expect(logItems[0]!.textContent).toContain("自动同步");
    expect(logItems[0]!.textContent).toContain("更新 1 篇文档");
    expect(logItems[1]!.textContent).toContain("启动同步");
    expect(logItems[1]!.textContent).toContain("启动同步失败");

    expect(screen.getByTestId("action-calibrate")).not.toBeNull();
    expect(screen.getByTestId("action-rebuild-index")).not.toBeNull();
    // 排除目录入口已收口至文档树底部「已排除目录」折叠区，不再挂于右上角同步胶囊
    expect(screen.queryByTestId("action-open-blacklist")).toBeNull();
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

describe("SPEC AppSideNav auto-expand/collapse (ADR-044)", () => {
  beforeEach(() => {
    setupDomShims();
  });

  afterEach(() => {
    cleanup();
  });

  it("defaults to collapsed icon rail and expands on mouse enter / collapses on mouse leave", async () => {
    const { container } = render(
      <AppSideNav
        activeSection="documents"
        onSelect={() => undefined}
        pendingCount={2}
        driftedCount={1}
      />,
    );

    const sider = container.querySelector(".ant-layout-sider");
    expect(sider).not.toBeNull();
    expect(sider?.getAttribute("data-collapsed")).toBe("true");
    expect(sider?.className).toContain("ant-layout-sider-collapsed");

    fireEvent.mouseEnter(sider!);
    expect(sider?.getAttribute("data-collapsed")).toBe("false");
    expect(sider?.className).not.toContain("ant-layout-sider-collapsed");

    fireEvent.mouseLeave(sider!);
    await waitFor(() => expect(sider?.getAttribute("data-collapsed")).toBe("true"));
    expect(sider?.className).toContain("ant-layout-sider-collapsed");
  });
});
