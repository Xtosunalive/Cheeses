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

  it("uses minimal icon+dot trigger without verbose text, omits redundant header/date in popover, and keeps logs + actions (ADR-045)", async () => {
    const user = userEvent.setup();
    render(<CapsuleHarness />);

    const trigger = await screen.findByTestId("sync-capsule-trigger");
    await waitFor(() => expect(trigger.getAttribute("data-sync-state")).toBe("active"));
    // 顶栏精简为纯图标+状态点，不再出现冗余「自动同步中」文字
    expect(trigger.textContent?.trim()).toBe("");
    expect(trigger.getAttribute("aria-label")).toContain("自动同步正常");

    await user.click(trigger);

    const capsule = await screen.findByTestId("sync-capsule");
    expect(capsule).not.toBeNull();
    // 浮层不再展示冗余顶部「实时监听已开启」与右上角日期时间
    expect(capsule.textContent).not.toContain("实时监听已开启");
    expect(capsule.textContent).not.toContain("2026-12-03");

    const logItems = screen.getAllByTestId("sync-log-item");
    expect(logItems.length).toBe(2);
    expect(logItems[0]!.textContent).toContain("自动同步");
    expect(logItems[0]!.textContent).toContain("更新 1 篇文档");
    expect(logItems[1]!.textContent).toContain("启动同步");
    expect(logItems[1]!.textContent).toContain("启动同步失败");

    expect(screen.getByTestId("action-calibrate")).not.toBeNull();
    expect(screen.getByTestId("action-rebuild-index")).not.toBeNull();
    expect(screen.queryByTestId("action-open-blacklist")).toBeNull();
  });

  it("立即校准 posts /api/library/scan; paused watcher flips trigger state to paused", async () => {
    const user = userEvent.setup();
    const paused = { ...STATUS_OK, watcher_enabled: false };
    vi.mocked(apiClient.getSystemStatus).mockResolvedValue(paused);
    render(<CapsuleHarness />);

    const trigger = await screen.findByTestId("sync-capsule-trigger");
    await waitFor(() => expect(trigger.getAttribute("data-sync-state")).toBe("paused"));
    expect(trigger.getAttribute("aria-label")).toContain("自动同步已暂停");

    await user.click(trigger);
    await user.click(await screen.findByTestId("action-calibrate"));

    await waitFor(() => expect(apiClient.scanLibrary).toHaveBeenCalledTimes(1));
  });
});

describe("SPEC AppSideNav auto-expand/collapse (ADR-045 auto-ontology NavRail)", () => {
  beforeEach(() => {
    setupDomShims();
  });

  afterEach(() => {
    cleanup();
  });

  it("defaults to 48px collapsed rail without badges, expands on mouse enter and collapses on mouse leave", async () => {
    const { container } = render(
      <AppSideNav activeSection="documents" onSelect={() => undefined} />,
    );

    const nav = screen.getByTestId("nav-rail");
    const hoverSurface = nav.firstElementChild as HTMLElement;
    expect(nav.getAttribute("data-collapsed")).toBe("true");
    // 彻底移除导航角标（ADR-045）
    expect(container.querySelector(".ant-badge")).toBeNull();

    fireEvent.mouseEnter(hoverSurface);
    expect(nav.getAttribute("data-collapsed")).toBe("false");

    fireEvent.mouseLeave(hoverSurface);
    await waitFor(() => expect(nav.getAttribute("data-collapsed")).toBe("true"));
  });
});
