// @vitest-environment happy-dom
import { LibrarySwitcher } from "@/components/shell/LibrarySwitcher";
import { apiClient, getLibraryGeneration } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { clearRecentDocs, getRecentDocIds, rememberRecentDoc } from "@/lib/recent-docs";
import { ToastApiBinding } from "@/lib/toast";
import { clearDirtySession, setDirtySession } from "@/lib/unsaved-guard";
import type { ListLibrariesResponse } from "@cheeses/shared";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createInteractiveQueryClient,
  flushModalMotion,
  setupDomShims,
} from "./helpers/ui-test-utils";

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return {
    ...actual,
    apiClient: {
      ...actual.apiClient,
      listLibraries: vi.fn(),
      registerLibrary: vi.fn(),
      switchLibrary: vi.fn(),
      updateLibrary: vi.fn(),
      deleteLibrary: vi.fn(),
      fetchChangesSince: vi.fn(),
    },
  };
});

const LIB_ALPHA = {
  id: "lib-alpha",
  display_name: "架构知识库",
  root_path: "/Users/demo/arch-vault",
  last_opened_at: "2026-12-12T10:00:00Z",
};

const LIB_BETA = {
  id: "lib-beta",
  display_name: "研究笔记",
  root_path: "/Users/demo/research-vault",
  last_opened_at: null,
};

function librariesPayload(overrides?: Partial<ListLibrariesResponse>): ListLibrariesResponse {
  return {
    active_library_id: "lib-alpha",
    libraries: [LIB_ALPHA, LIB_BETA],
    ...overrides,
  };
}

function renderSwitcher(client: QueryClient, onLibrarySwitched = vi.fn()) {
  return {
    onLibrarySwitched,
    ...render(
      <AntApp>
        <ToastApiBinding />
        <QueryClientProvider client={client}>
          <LibrarySwitcher libraryName="架构知识库" onLibrarySwitched={onLibrarySwitched} />
        </QueryClientProvider>
      </AntApp>,
    ),
  };
}

describe("LibrarySwitcher & ManageLibrariesModal", () => {
  beforeEach(() => {
    setupDomShims();
    clearDirtySession("test-concept");
    clearRecentDocs();
    vi.mocked(apiClient.listLibraries).mockReset();
    vi.mocked(apiClient.listLibraries).mockResolvedValue(librariesPayload());
    vi.mocked(apiClient.registerLibrary).mockReset();
    vi.mocked(apiClient.switchLibrary).mockReset();
    vi.mocked(apiClient.updateLibrary).mockReset();
    vi.mocked(apiClient.deleteLibrary).mockReset();
  });

  afterEach(() => {
    clearDirtySession("test-concept");
    clearRecentDocs();
    flushModalMotion();
    cleanup();
  });

  it("displays active library name, lists options, and switches library with cache clear & generation bump", async () => {
    const user = userEvent.setup();
    const client = createInteractiveQueryClient();
    client.setQueryData(queryKeys.concepts(), { items: [{ id: "c1" }], total: 1 });
    const clearSpy = vi.spyOn(client, "clear");

    vi.mocked(apiClient.switchLibrary).mockResolvedValue({
      active_library_id: LIB_BETA.id,
      library: LIB_BETA,
    });

    const genBefore = getLibraryGeneration();
    rememberRecentDoc("doc-stale");
    const { onLibrarySwitched } = renderSwitcher(client);

    const trigger = await screen.findByTestId("library-switcher-trigger");
    expect(trigger.textContent).toContain("架构知识库");

    await user.click(trigger);

    const betaOption = await screen.findByTestId("library-option-lib-beta");
    expect(screen.getByTestId("open-manage-libraries")).not.toBeNull();

    await user.click(betaOption);

    await waitFor(() => {
      expect(apiClient.switchLibrary).toHaveBeenCalledWith("lib-beta");
      expect(clearSpy).toHaveBeenCalled();
      expect(onLibrarySwitched).toHaveBeenCalledTimes(1);
    });
    expect(getLibraryGeneration()).toBe(genBefore + 1);
    expect(getRecentDocIds()).toEqual([]);
    expect(client.getQueryData(queryKeys.concepts())).toBeUndefined();
    expect(await screen.findByText("已切换至知识库「研究笔记」")).not.toBeNull();
  });

  it("prompts unsaved changes guard before switching when dirty session exists", async () => {
    const user = userEvent.setup();
    const client = createInteractiveQueryClient();
    setDirtySession("test-concept", "概念「Kafka」的编辑内容");

    vi.mocked(apiClient.switchLibrary).mockResolvedValue({
      active_library_id: LIB_BETA.id,
      library: LIB_BETA,
    });

    const { onLibrarySwitched } = renderSwitcher(client);

    await user.click(await screen.findByTestId("library-switcher-trigger"));
    await user.click(await screen.findByTestId("library-option-lib-beta"));

    expect((await screen.findAllByText("存在未保存的修改")).length).toBeGreaterThan(0);
    expect(apiClient.switchLibrary).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "放弃修改并离开" }));

    await waitFor(() => {
      expect(apiClient.switchLibrary).toHaveBeenCalledWith("lib-beta");
      expect(onLibrarySwitched).toHaveBeenCalledTimes(1);
    });
  });

  it("shows error toast and preserves state when switchLibrary fails (e.g. 409)", async () => {
    const user = userEvent.setup();
    const client = createInteractiveQueryClient();
    const clearSpy = vi.spyOn(client, "clear");
    const genBefore = getLibraryGeneration();
    rememberRecentDoc("doc-keep");

    vi.mocked(apiClient.switchLibrary).mockRejectedValue(
      new Error("当前有正在运行的发现任务，请等待完成后再切换知识库"),
    );

    const { onLibrarySwitched } = renderSwitcher(client);

    await user.click(await screen.findByTestId("library-switcher-trigger"));
    await user.click(await screen.findByTestId("library-option-lib-beta"));

    expect(
      await screen.findByText("当前有正在运行的发现任务，请等待完成后再切换知识库"),
    ).not.toBeNull();
    expect(clearSpy).not.toHaveBeenCalled();
    expect(onLibrarySwitched).not.toHaveBeenCalled();
    expect(getLibraryGeneration()).toBe(genBefore);
    expect(getRecentDocIds()).toEqual(["doc-keep"]);
  });

  it("ManageLibrariesModal supports error retry, register, inline rename, and Popconfirm unbind", async () => {
    const user = userEvent.setup();
    const client = createInteractiveQueryClient();

    vi.mocked(apiClient.registerLibrary).mockResolvedValue({
      library: {
        id: "lib-gamma",
        display_name: "新知识库",
        root_path: "/Users/demo/new-vault",
        last_opened_at: null,
      },
      active_library_id: "lib-alpha",
    });
    vi.mocked(apiClient.updateLibrary).mockResolvedValue({
      library: { ...LIB_BETA, display_name: "论文笔记" },
    });
    vi.mocked(apiClient.deleteLibrary).mockResolvedValue({
      removed_id: "lib-beta",
      active_library_id: "lib-alpha",
    });

    renderSwitcher(client);

    await user.click(await screen.findByTestId("library-switcher-trigger"));
    await user.click(await screen.findByTestId("open-manage-libraries"));

    expect(await screen.findByTestId("manage-libraries-list")).not.toBeNull();
    // Active library has neutral "当前" tag and disabled delete button
    expect(screen.getByText("当前")).not.toBeNull();
    expect((screen.getByTestId("btn-delete-library-lib-alpha") as HTMLButtonElement).disabled).toBe(
      true,
    );

    // Register new library
    await user.type(screen.getByTestId("input-library-root-path"), "/Users/demo/new-vault");
    await user.type(screen.getByTestId("input-library-display-name"), "新知识库");
    await user.click(screen.getByTestId("btn-register-library"));

    await waitFor(() => {
      expect(apiClient.registerLibrary).toHaveBeenCalledWith({
        root_path: "/Users/demo/new-vault",
        display_name: "新知识库",
      });
    });

    // Inline rename non-active library
    await user.click(screen.getByTestId("btn-rename-library-lib-beta"));
    const renameInput = screen.getByTestId("input-rename-library-lib-beta");
    await user.clear(renameInput);
    await user.type(renameInput, "论文笔记");
    await user.click(screen.getByTestId("btn-confirm-rename-lib-beta"));

    await waitFor(() => {
      expect(apiClient.updateLibrary).toHaveBeenCalledWith("lib-beta", {
        display_name: "论文笔记",
      });
    });

    // Unbind non-active library via Popconfirm
    await user.click(screen.getByTestId("btn-delete-library-lib-beta"));
    expect(
      await screen.findByText(
        "确定解绑该知识库吗？仅从列表移除，不会删除磁盘上的任何 Markdown 或库文件。",
      ),
    ).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "确定解绑" }));

    await waitFor(() => {
      expect(apiClient.deleteLibrary).toHaveBeenCalledWith("lib-beta");
    });
  });

  it("ManageLibrariesModal shows error state with retry and empty state honestly", async () => {
    const user = userEvent.setup();
    const client = createInteractiveQueryClient();

    vi.mocked(apiClient.listLibraries)
      .mockResolvedValueOnce(librariesPayload()) // initial switcher load
      .mockRejectedValueOnce(new Error("注册表读取失败")) // modal open load fails
      .mockResolvedValueOnce({ active_library_id: null, libraries: [] }); // retry returns empty

    renderSwitcher(client);

    await user.click(await screen.findByTestId("library-switcher-trigger"));
    await user.click(await screen.findByTestId("open-manage-libraries"));

    expect(await screen.findByTestId("manage-libraries-error")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: /重\s*试/ }));

    expect(await screen.findByTestId("manage-libraries-empty")).not.toBeNull();
  });

  it("requestJson discards stale responses with AbortError when libraryGeneration bumps mid-flight", async () => {
    const { bumpLibraryGeneration, requestJson } = await import("@/lib/api-client-core");
    let resolveFetch!: (res: Response) => void;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    try {
      const pending = requestJson<{ ok: boolean }>("/api/concepts");
      bumpLibraryGeneration();
      resolveFetch(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("caps long library names on topbar trigger and dropdown items (D2)", async () => {
    const user = userEvent.setup();
    const longName = "极长知识库名称".repeat(12).slice(0, 80);
    vi.mocked(apiClient.listLibraries).mockResolvedValue({
      active_library_id: "lib-long",
      libraries: [
        { id: "lib-long", display_name: longName, root_path: "/tmp/long", last_opened_at: null },
      ],
    });

    const client = createInteractiveQueryClient();
    renderSwitcher(client);

    const trigger = await screen.findByTestId("library-switcher-trigger");
    expect(trigger.className).toContain("max-w-44");
    expect(trigger.className).toContain("min-w-0");

    await user.click(trigger);
    const option = await screen.findByTestId("library-option-lib-long");
    expect(option.className).toContain("max-w-64");
    expect(option.className).toContain("min-w-0");
  });

  it("RemoteChangesNotifier resets polling cursor to 0 when remounted on libraryGeneration change (D1)", async () => {
    const { RemoteChangesNotifier } = await import("@/components/shell/RemoteChangesBanner");
    const fetchMock = vi.mocked(apiClient.fetchChangesSince);
    fetchMock.mockResolvedValue({ cursor: 0, latest_cursor: 42, changes: [] });

    const client = createInteractiveQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <RemoteChangesNotifier key={0} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(0);
    });

    fetchMock.mockClear();
    fetchMock.mockResolvedValue({ cursor: 0, latest_cursor: 3, changes: [] });

    rerender(
      <QueryClientProvider client={client}>
        <RemoteChangesNotifier key={1} />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(0);
    });
  });

  it("ManageLibrariesModal supports one-step register and switch via activate: true", async () => {
    const user = userEvent.setup();
    const client = createInteractiveQueryClient();
    const clearSpy = vi.spyOn(client, "clear");
    const genBefore = getLibraryGeneration();
    rememberRecentDoc("doc-stale-2");

    vi.mocked(apiClient.registerLibrary).mockResolvedValue({
      library: LIB_BETA,
      active_library_id: LIB_BETA.id,
    });

    const { onLibrarySwitched } = renderSwitcher(client);

    await user.click(await screen.findByTestId("library-switcher-trigger"));
    await user.click(await screen.findByTestId("open-manage-libraries"));

    await user.type(screen.getByTestId("input-library-root-path"), "/tmp/vault-beta");
    await user.click(screen.getByTestId("btn-register-and-switch-library"));

    await waitFor(() => {
      expect(apiClient.registerLibrary).toHaveBeenCalledWith({
        root_path: "/tmp/vault-beta",
        activate: true,
      });
      expect(clearSpy).toHaveBeenCalled();
      expect(getLibraryGeneration()).toBe(genBefore + 1);
      expect(getRecentDocIds()).toEqual([]);
      expect(onLibrarySwitched).toHaveBeenCalledTimes(1);
    });
  });

  it("attaches X-Cheeses-Library-Id on mutating requests and does not overwrite expectedLibraryId on background GET", async () => {
    const { requestJson, setExpectedLibraryId, getExpectedLibraryId } = await import(
      "@/lib/api-client-core"
    );
    setExpectedLibraryId("lib-alpha");

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-cheeses-active-library-id": "lib-beta",
        },
      });
    });

    try {
      await requestJson<{ ok: boolean }>("/api/system/status");
      expect(getExpectedLibraryId()).toBe("lib-alpha");

      await requestJson<{ ok: boolean }>("/api/concepts", {
        method: "POST",
        body: JSON.stringify({ name: "Test" }),
      });
      const postCall = fetchSpy.mock.calls[1];
      const headers = (postCall?.[1]?.headers ?? {}) as Record<string, string>;
      expect(headers["x-cheeses-library-id"]).toBe("lib-alpha");
    } finally {
      setExpectedLibraryId(null);
      fetchSpy.mockRestore();
    }
  });
});
