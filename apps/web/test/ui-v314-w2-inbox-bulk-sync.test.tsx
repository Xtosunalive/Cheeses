// @vitest-environment happy-dom
import { InboxBulkSyncControl } from "@/features/sources/InboxBulkSyncControl";
import { apiClient } from "@/lib/api-client";
import { ApiClientError, bumpLibraryGeneration, setExpectedLibraryId } from "@/lib/api-client-core";
import { AuthProvider, useAuth } from "@/lib/auth-context";
import { queryKeys } from "@/lib/query-keys";
import type { DocumentListItem, DocumentsTreeResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInteractiveQueryClient, setupDomShims } from "./helpers/ui-test-utils";

vi.mock("@/lib/api-client", async () => {
  const { ApiClientError: CoreApiClientError } = await import("@/lib/api-client-core");
  return {
    ApiClientError: CoreApiClientError,
    apiClient: {
      getAuthStatus: vi.fn(),
      login: vi.fn(),
      logout: vi.fn(),
      getDocumentsTree: vi.fn(),
      listConcepts: vi.fn(),
      acknowledgeDocument: vi.fn(async () => ({ document: {} })),
    },
  };
});

function makeDoc(id: string, relativePath: string): DocumentListItem {
  return {
    id,
    source_root: "vault",
    mount_status: "mounted",
    excluded_by_blacklist: false,
    relative_path: relativePath,
    title: relativePath,
    content_hash: "sha256:new",
    acknowledged_hash: "sha256:old",
    status: "drifted",
    ingested_at: "2026-12-20T10:00:00Z",
    acknowledged_at: "2026-12-20T10:00:00Z",
    concepts_count: 1,
    pending_count: 0,
  };
}

const GLOBAL_DRIFTED = [
  makeDoc("doc-a", "notes/a.md"),
  makeDoc("doc-b", "deep/dir/b.md"),
  makeDoc("doc-c", "other/c.md"),
];

function treeResponse(items: DocumentListItem[]): DocumentsTreeResponse {
  return { tree: [], items, total: 18, drifted_count: items.length };
}

function renderControl() {
  const onGoToReview = vi.fn();
  const qc = createInteractiveQueryClient();
  render(
    <ConfigProvider>
      <AntApp>
        <QueryClientProvider client={qc}>
          <InboxBulkSyncControl onGoToReview={onGoToReview} />
        </QueryClientProvider>
      </AntApp>
    </ConfigProvider>,
  );
  return { onGoToReview, qc };
}

async function openConfirm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId("btn-sync-all"));
  await screen.findByText(/将同步当前知识库中全部 3 篇待同步文档。待核对的原文引用不会被修改。/);
}

describe("v3.14 W2 (#274) inbox bulk sync (UI-R5-02~05)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.clearAllMocks();
    vi.mocked(apiClient.listConcepts).mockResolvedValue({
      items: [
        { freshness: "source_changed", evidence_count: 3 },
        { freshness: "fresh" },
        { freshness: "source_deleted" },
        {},
      ],
    } as never);
    setExpectedLibraryId("lib-1");
    vi.mocked(apiClient.getDocumentsTree).mockResolvedValue(treeResponse(GLOBAL_DRIFTED));
    vi.mocked(apiClient.acknowledgeDocument).mockResolvedValue({ document: {} } as never);
  });

  afterEach(() => {
    cleanup();
  });

  it("queries the whole-library visible drifted list without directory filtering and shows the exact count", async () => {
    const user = userEvent.setup();
    renderControl();
    await openConfirm(user);

    expect(apiClient.listConcepts).not.toHaveBeenCalled();
    expect(apiClient.getDocumentsTree).toHaveBeenCalledWith({ drifted_only: true });
    expect(screen.queryByText(/目录/)).toBeNull();
    await user.click(screen.getByRole("button", { name: /取\s*消/ }));
    expect(apiClient.acknowledgeDocument).not.toHaveBeenCalled();
  });

  it("runs sequentially with progress, then lists synced docs and keeps the pending-review count", async () => {
    const user = userEvent.setup();
    const { onGoToReview } = renderControl();
    await openConfirm(user);

    let resolveSecond: (() => void) | undefined;
    vi.mocked(apiClient.acknowledgeDocument).mockImplementation((id: string) => {
      if (id === "doc-b") {
        return new Promise((resolve) => {
          resolveSecond = () => resolve({ document: {} } as never);
        });
      }
      return Promise.resolve({ document: {} } as never);
    });

    await user.click(screen.getByRole("button", { name: /确认同步/ }));
    // 第一篇已完成、第二篇挂起：进度停在 1 / 3，且串行只发出 1 次完成。
    await waitFor(() =>
      expect(screen.getByTestId("inbox-sync-progress").textContent).toContain("1 / 3"),
    );
    expect(apiClient.acknowledgeDocument).toHaveBeenCalledTimes(2);
    expect(vi.mocked(apiClient.acknowledgeDocument).mock.calls.map((call) => call[0])).toEqual([
      "doc-a",
      "doc-b",
    ]);
    expect(screen.getByTestId("inbox-sync-progress").textContent).not.toContain("2 / 3");

    await act(async () => {
      resolveSecond?.();
    });

    const result = await screen.findByTestId("inbox-sync-result");
    expect(within(result).getByTestId("inbox-sync-synced-count").textContent).toBe("已同步 3 篇");
    expect((await within(result).findByTestId("inbox-sync-pending-review-count")).textContent).toBe(
      "2 条引用待核对",
    );
    expect(apiClient.listConcepts).toHaveBeenCalledTimes(1);
    expect(apiClient.listConcepts).toHaveBeenCalledWith({ status: "all" });
    expect(screen.queryByTestId("inbox-sync-failed-count")).toBeNull();
    expect(screen.getByTestId("inbox-sync-synced-section").textContent).toContain("notes/a");

    await user.click(screen.getByTestId("btn-go-review"));
    expect(onGoToReview).toHaveBeenCalled();
  });

  it("cancels mid-run without continuing and keeps partial progress", async () => {
    const user = userEvent.setup();
    renderControl();
    await openConfirm(user);

    let releaseSecond: (() => void) | undefined;
    vi.mocked(apiClient.acknowledgeDocument).mockImplementation((id: string) => {
      if (id === "doc-b") {
        return new Promise((resolve) => {
          releaseSecond = () => resolve({ document: {} } as never);
        });
      }
      return Promise.resolve({ document: {} } as never);
    });

    await user.click(screen.getByRole("button", { name: /确认同步/ }));
    // 第一篇完成进入第二篇（挂起），此时取消：第二篇未完成不再续发第三篇。
    await waitFor(() =>
      expect(screen.getByTestId("inbox-sync-progress").textContent).toContain("1 / 3"),
    );
    await user.click(screen.getByTestId("inbox-sync-cancel"));
    await act(async () => {
      releaseSecond?.();
    });
    await screen.findByTestId("inbox-sync-result");
    expect(screen.queryByTestId("inbox-sync-cancel")).toBeNull();
    expect(apiClient.acknowledgeDocument).toHaveBeenCalledTimes(2);
    expect(vi.mocked(apiClient.acknowledgeDocument).mock.calls.map((call) => call[0])).toEqual([
      "doc-a",
      "doc-b",
    ]);
    expect(screen.getByTestId("inbox-sync-result").textContent).toContain("已取消");
    expect(screen.getByTestId("inbox-sync-synced-count").textContent).toBe("已同步 2 篇");
  });

  it("lists failures per document and retries only the failed ones", async () => {
    const user = userEvent.setup();
    renderControl();
    await openConfirm(user);

    vi.mocked(apiClient.acknowledgeDocument).mockImplementation((id: string) => {
      if (id === "doc-b") {
        return Promise.reject(new ApiClientError(403, "ROLE_FORBIDDEN", "服务端原文"));
      }
      if (id === "doc-c") {
        return Promise.reject(new ApiClientError(409, "CONFLICT_DISK_MODIFIED", "服务端原文"));
      }
      return Promise.resolve({ document: {} } as never);
    });

    await user.click(screen.getByRole("button", { name: /确认同步/ }));
    const result = await screen.findByTestId("inbox-sync-result");
    expect(within(result).getByTestId("inbox-sync-synced-count").textContent).toBe("已同步 1 篇");
    expect(within(result).getByTestId("inbox-sync-failed-count").textContent).toBe("2 篇失败");
    const failedItems = screen.getAllByTestId("inbox-sync-failed-item");
    expect(failedItems[0]?.textContent).toContain("无法同步，请检查权限");
    expect(failedItems[1]?.textContent).toContain("内容已变更，请刷新后重试");
    expect(failedItems.every((item) => !item.textContent?.includes("服务端原文"))).toBe(true);

    vi.mocked(apiClient.acknowledgeDocument).mockClear();
    vi.mocked(apiClient.acknowledgeDocument).mockResolvedValue({ document: {} } as never);
    await user.click(screen.getByTestId("btn-retry-failed"));
    await waitFor(() => expect(screen.queryByTestId("inbox-sync-failed-section")).toBeNull());
    expect(apiClient.acknowledgeDocument).toHaveBeenCalledTimes(2);
    expect(apiClient.acknowledgeDocument).toHaveBeenCalledWith("doc-b");
    expect(apiClient.acknowledgeDocument).toHaveBeenCalledWith("doc-c");
    expect(apiClient.acknowledgeDocument).not.toHaveBeenCalledWith("doc-a");
    expect(screen.getByTestId("inbox-sync-synced-count").textContent).toBe("已同步 3 篇");
    expect((await screen.findByTestId("inbox-sync-pending-review-count")).textContent).toBe(
      "2 条引用待核对",
    );
  });

  it("refreshes an inactive overview after sync, with retry instead of a false zero", async () => {
    const user = userEvent.setup();
    const { qc } = renderControl();
    qc.setQueryData(["concepts", { status: "all" }], { items: [] });
    vi.mocked(apiClient.listConcepts).mockRejectedValueOnce(new Error("offline"));
    await openConfirm(user);
    await user.click(screen.getByRole("button", { name: /确认同步/ }));
    const retry = await screen.findByRole("button", { name: /重新获取待核对数/ });
    expect(screen.queryByText("0 条引用待核对")).toBeNull();
    await user.click(retry);
    await screen.findByText("2 条引用待核对");
    expect(apiClient.acknowledgeDocument).toHaveBeenCalledTimes(3);
    expect(apiClient.listConcepts).toHaveBeenCalledTimes(2);
  });

  it("discards the previous account's pending overview before syncing in the same library", async () => {
    const user = userEvent.setup();
    const qc = createInteractiveQueryClient();
    const key = queryKeys.concepts({ status: "all" });
    const account = (id: string) => ({
      account: { account_id: id },
      user: { user_id: id },
      steward_domain_ids: [],
    });
    let current = "A";
    vi.mocked(apiClient.getAuthStatus).mockImplementation(
      async () =>
        ({
          auth_mode: "required",
          authenticated: Boolean(current),
          ...account(current),
        }) as never,
    );
    vi.mocked(apiClient.logout).mockImplementation(async () => {
      current = "";
      return { ok: true } as never;
    });
    vi.mocked(apiClient.login).mockImplementation(async () => {
      current = "B";
      return account(current) as never;
    });
    function Session() {
      const auth = useAuth();
      if (!auth.status) return null;
      if (!auth.status.authenticated)
        return (
          <button
            type="button"
            onClick={() => void auth.login({ username: "B", password: "test" })}
          >
            登录 B
          </button>
        );
      if (auth.status.account?.account_id === "A")
        return (
          <button type="button" onClick={() => void auth.logout()}>
            退出 A
          </button>
        );
      return <InboxBulkSyncControl onGoToReview={vi.fn()} />;
    }
    render(
      <AntApp>
        <QueryClientProvider client={qc}>
          <AuthProvider>
            <Session />
          </AuthProvider>
        </QueryClientProvider>
      </AntApp>,
    );
    await screen.findByText("退出 A");
    let release!: () => void;
    const late = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = qc.prefetchQuery({
      queryKey: key,
      queryFn: async () => {
        await late;
        return { items: [{ freshness: "source_deleted" }] };
      },
    });
    await user.click(screen.getByText("退出 A"));
    await user.click(await screen.findByText("登录 B"));
    await screen.findByTestId("btn-sync-all");
    expect(qc.getQueryState(key)).toBeUndefined();
    await openConfirm(user);
    expect(apiClient.listConcepts).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /确认同步/ }));
    await screen.findByText("2 条引用待核对");
    await act(async () => {
      release();
      await pending;
    });
    expect(screen.getByTestId("inbox-sync-pending-review-count").textContent).toBe(
      "2 条引用待核对",
    );
    expect(apiClient.listConcepts).toHaveBeenCalledTimes(1);
  });

  it.each(["running", "done"])(
    "resets %s sync when auth refresh switches account directly",
    async (phase) => {
      const user = userEvent.setup();
      const qc = createInteractiveQueryClient();
      let accountId = "A";
      vi.mocked(apiClient.getAuthStatus).mockImplementation(
        async () =>
          ({
            auth_mode: "required",
            authenticated: true,
            account: { account_id: accountId },
            user: { user_id: accountId },
            steward_domain_ids: [],
          }) as never,
      );
      function Session() {
        const { status } = useAuth();
        if (!status) return null;
        return (
          <section>
            <span>{status.account?.account_id}</span>
            <InboxBulkSyncControl onGoToReview={vi.fn()} />
          </section>
        );
      }
      render(
        <AntApp>
          <QueryClientProvider client={qc}>
            <AuthProvider>
              <Session />
            </AuthProvider>
          </QueryClientProvider>
        </AntApp>,
      );
      await screen.findByText("A");
      let release!: () => void;
      const paused = new Promise<void>((resolve) => {
        release = resolve;
      });
      if (phase === "running")
        vi.mocked(apiClient.acknowledgeDocument).mockImplementationOnce(async () => {
          await paused;
          return { document: {} } as never;
        });
      await openConfirm(user);
      await user.click(screen.getByRole("button", { name: /确认同步/ }));
      if (phase === "running") await screen.findByTestId("inbox-sync-progress");
      else await screen.findByText("2 条引用待核对");
      accountId = "B";
      await act(async () => {
        await qc.refetchQueries({ queryKey: queryKeys.authStatus });
      });
      await screen.findByText("B");
      await act(async () => {
        release();
        await paused;
      });
      expect(screen.queryByTestId("inbox-sync-progress")).toBeNull();
      expect(screen.queryByTestId("inbox-sync-result")).toBeNull();
      expect(qc.getQueryState(queryKeys.concepts({ status: "all" }))).toBeUndefined();
      expect(apiClient.acknowledgeDocument).toHaveBeenCalledTimes(phase === "running" ? 1 : 3);
    },
  );

  it("stops continuation and discards stale results when the library changes mid-run", async () => {
    const user = userEvent.setup();
    renderControl();
    await openConfirm(user);

    let releaseFirst: (() => void) | undefined;
    vi.mocked(apiClient.acknowledgeDocument).mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseFirst = () => resolve({ document: {} } as never);
        }),
    );

    await user.click(screen.getByRole("button", { name: /确认同步/ }));
    await screen.findByTestId("inbox-sync-progress");

    setExpectedLibraryId("lib-2");
    bumpLibraryGeneration();
    await act(async () => {
      releaseFirst?.();
    });

    await waitFor(() => expect(screen.queryByTestId("inbox-sync-progress")).toBeNull());
    expect(screen.queryByTestId("inbox-sync-result")).toBeNull();
    expect(apiClient.acknowledgeDocument).toHaveBeenCalledTimes(1);
  });

  it("shows the empty state and never submits when the whole-library list is empty", async () => {
    const user = userEvent.setup();
    vi.mocked(apiClient.getDocumentsTree).mockResolvedValue(treeResponse([]));
    renderControl();
    await user.click(screen.getByTestId("btn-sync-all"));
    await screen.findByText("当前知识库没有待同步文档");
    expect(apiClient.acknowledgeDocument).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /确认同步/ })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /确认同步/ }));
    expect(apiClient.acknowledgeDocument).not.toHaveBeenCalled();
  });
});
