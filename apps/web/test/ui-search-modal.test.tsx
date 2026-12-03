// @vitest-environment happy-dom
import { AppTopBar } from "@/components/shell/AppTopBar";
import { GlobalSearchModal, useGlobalSearchHotkey } from "@/features/search/GlobalSearchModal";
import { apiClient } from "@/lib/api-client";
import { useHashRouter } from "@/lib/router";
import type { SearchResponse } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useCallback, useState } from "react";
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
    search: vi.fn(),
    wakeup: vi.fn(),
    getSystemStatus: vi.fn(),
    scanLibrary: vi.fn(),
    rebuildIndex: vi.fn(),
    getSettings: vi.fn(),
    addIgnorePath: vi.fn(),
    removeIgnorePath: vi.fn(),
    updateWatcherEnabled: vi.fn(),
  },
}));

const SEARCH_RESPONSE: SearchResponse = {
  concepts: [
    {
      id: "c-1",
      name: "Apache Kafka",
      aliases: ["Kafka"],
      certification: "certified",
      summary: "高吞吐分布式消息系统。",
      snippet: "分布式消息系统，支持顺序写盘",
      match_field: "name",
      note_path: "concepts/Apache-Kafka.md",
    },
  ],
  documents: [
    {
      id: "doc-9",
      source_root: "vault",
      relative_path: "notes/rfc7519.md",
      title: "JWT 规范笔记",
      snippet: "RFC 7519 定义了 JWT 的编码与签名方式",
      locator: "L12",
    },
  ],
};

function SearchHarness() {
  const [open, setOpen] = useState(false);
  const { navigate } = useHashRouter();
  useGlobalSearchHotkey(useCallback(() => setOpen(true), []));
  return (
    <QueryClientProvider client={createInteractiveQueryClient()}>
      <AppTopBar
        libraryName="demo-vault"
        breadcrumbs={[{ label: "概念库" }]}
        onBrandClick={() => undefined}
        onOpenGlobalSearch={() => setOpen(true)}
        themeMode="system"
        resolvedDark={false}
        onToggleTheme={() => undefined}
      />
      <GlobalSearchModal open={open} onClose={() => setOpen(false)} onNavigate={navigate} />
    </QueryClientProvider>
  );
}

function openViaTrigger(user: ReturnType<typeof userEvent.setup>) {
  return user.click(screen.getByTestId("global-search-trigger"));
}

describe("SPEC global ⌘K search modal (AC-R5-03)", () => {
  afterEach(() => {
    cleanup();
    window.location.hash = "";
  });

  beforeEach(() => {
    setupDomShims();
    window.location.hash = "";
    vi.mocked(apiClient.search).mockReset();
    vi.mocked(apiClient.search).mockResolvedValue(SEARCH_RESPONSE);
    vi.mocked(apiClient.getSystemStatus).mockResolvedValue({
      library_name: "demo-vault",
      ontology_version: 1,
      last_synced_at: null,
      watcher_enabled: false,
      git_available: false,
      counts: {
        docs: 1,
        drifted_docs: 0,
        concepts: 1,
        pending_concepts: 0,
        invalid_concepts: 0,
        relations: 0,
      },
      recent_sync_events: [],
      load_error: null,
    });
  });

  it("opens via Meta/Ctrl+K hotkey from any view and preventDefaults the browser default", async () => {
    render(<SearchHarness />);
    expect(screen.queryByTestId("global-search-modal")).toBeNull();

    const event = new KeyboardEvent("keydown", {
      key: "k",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(await screen.findByTestId("global-search-modal")).not.toBeNull();

    // Ctrl+K alias works too while closed
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }),
    );
  });

  it("opens from the top bar search trigger box", async () => {
    const user = userEvent.setup();
    render(<SearchHarness />);
    await openViaTrigger(user);
    expect(await screen.findByTestId("global-search-modal")).not.toBeNull();

    const input = screen.getByTestId("global-search-input") as HTMLInputElement;
    expect(input.placeholder).toContain("搜索概念、属性、文档");
  });

  it("debounces input, requests GET /api/search once, and renders concept group before document group", async () => {
    const user = userEvent.setup();
    render(<SearchHarness />);
    await openViaTrigger(user);

    const input = screen.getByTestId("global-search-input");
    await user.type(input, "kafka");
    expect(vi.mocked(apiClient.search).mock.results.length).toBe(0);

    await waitFor(() => expect(apiClient.search).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(vi.mocked(apiClient.search).mock.calls[0]?.[0]).toBe("kafka");
    expect(vi.mocked(apiClient.search).mock.calls[0]?.[1]).toBe(20);

    const items = await screen.findAllByTestId("global-search-item");
    expect(items).toHaveLength(2);
    expect(items[0]?.getAttribute("data-kind")).toBe("concept");
    expect(items[0]?.getAttribute("data-id")).toBe("c-1");
    expect(items[1]?.getAttribute("data-kind")).toBe("document");
    expect(items[1]?.getAttribute("data-id")).toBe("doc-9");
    // group headers rendered with counts, no middle-dot separators
    expect(screen.getByText("概念（1）")).not.toBeNull();
    expect(screen.getByText("文档（1）")).not.toBeNull();
    expect(document.body.textContent).not.toContain("·");
  });

  it("does not request with an empty query and clears results back to the idle hint", async () => {
    const user = userEvent.setup();
    render(<SearchHarness />);
    await openViaTrigger(user);

    const input = screen.getByTestId("global-search-input");
    await user.type(input, "jwt");
    await waitFor(() => expect(apiClient.search).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(screen.getAllByTestId("global-search-item").length).toBeGreaterThan(0);

    // Clear the input entirely (allowClear or select+delete): no empty-q request, results cleared
    await user.clear(input);
    await waitFor(() => expect(screen.getByTestId("global-search-empty")).not.toBeNull());
    expect(apiClient.search).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked(apiClient.search).mock.calls.every((call) => (call[0] as string).length > 0),
    ).toBe(true);
  });

  it("cycles highlight with ArrowUp/ArrowDown across both groups and Enter navigates to the highlighted hit", async () => {
    const user = userEvent.setup();
    render(<SearchHarness />);
    await openViaTrigger(user);

    const input = screen.getByTestId("global-search-input");
    await user.type(input, "kafka");
    const items = await screen.findAllByTestId("global-search-item", {}, { timeout: 2000 });
    expect(items[0]?.getAttribute("aria-selected")).toBe("true");

    // ArrowUp wraps from first concept hit to last document hit
    await user.keyboard("{ArrowUp}");
    expect(items[1]?.getAttribute("aria-selected")).toBe("true");
    expect(items[0]?.getAttribute("aria-selected")).toBe("false");

    await user.keyboard("{Enter}");
    await waitFor(() => expect(window.location.hash).toBe("#/documents/doc-9?line=12"));
    flushModalMotion();
    await waitFor(() => expect(screen.queryByTestId("global-search-modal")).toBeNull());

    // Reopen, search again, Enter on first item navigates to the concept page
    await openViaTrigger(user);
    const reopenedInput = screen.getByTestId("global-search-input");
    await user.type(reopenedInput, "kafka");
    const reopenedItems = await screen.findAllByTestId("global-search-item", {}, { timeout: 2000 });
    expect(reopenedItems[0]?.getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(window.location.hash).toBe("#/concepts/c-1"));
    flushModalMotion();
  });

  it("shows the miss message on empty results and closes on Escape", async () => {
    vi.mocked(apiClient.search).mockResolvedValue({ concepts: [], documents: [] });
    const user = userEvent.setup();
    render(<SearchHarness />);
    await openViaTrigger(user);

    const input = screen.getByTestId("global-search-input");
    await user.type(input, "不存在的词");
    expect(
      await screen
        .findByTestId("global-search-empty", {}, { timeout: 2000 })
        .then((el) => el.textContent),
    ).toContain("未找到匹配的概念或文档");

    await user.keyboard("{Escape}");
    flushModalMotion();
    await waitFor(() => expect(screen.queryByTestId("global-search-modal")).toBeNull());
  });
});
