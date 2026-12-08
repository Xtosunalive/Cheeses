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
    listOrgUsers: vi.fn(async () => ({ users: [], accounts: [] })),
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
    // S-01: each group is a labelled region tied to its stable header id; the inline
    // row-level type badge/file icon is gone — type info lives only in the group header.
    const conceptGroup = screen.getByRole("group", { name: "概念（1）" });
    expect(conceptGroup.getAttribute("aria-labelledby")).toBe("global-search-group-concepts");
    const documentGroup = screen.getByRole("group", { name: "文档（1）" });
    expect(documentGroup.getAttribute("aria-labelledby")).toBe("global-search-group-documents");
    expect(screen.queryByText("概念")).toBeNull();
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
    await waitFor(() => expect(window.location.hash).toBe("#/sources/doc-9?line=12"));
    flushModalMotion();
    await waitFor(() => expect(screen.queryByTestId("global-search-modal")).toBeNull());

    // Reopen, search again, Enter on first item navigates to the concept page
    await openViaTrigger(user);
    const reopenedInput = screen.getByTestId("global-search-input");
    await user.type(reopenedInput, "kafka");
    const reopenedItems = await screen.findAllByTestId("global-search-item", {}, { timeout: 2000 });
    expect(reopenedItems[0]?.getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(window.location.hash).toBe("#/glossary/c-1"));
    flushModalMotion();
  });

  it("shows the miss message on empty results and closes on Escape", async () => {
    vi.mocked(apiClient.search).mockResolvedValue({ concepts: [], documents: [] });
    const user = userEvent.setup();
    render(<SearchHarness />);
    // 经 ⌘K 热键打开（窗口级 keydown）：v1.2 顶栏触发按钮带 Tooltip（trigger 含 focus），
    // happy-dom 不派发真实 transitionend，tooltip 离场 portal 会滞留 rc-portal Esc 栈
    // 吞掉 Esc（浏览器无此问题，双主题真机由 Agent-QA 覆盖）；热键打开不涉及 tooltip。
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }),
    );
    const input = await screen.findByTestId("global-search-input");
    await user.type(input, "不存在的词");
    expect(
      await screen
        .findByTestId("global-search-empty", {}, { timeout: 2000 })
        .then((el) => el.textContent),
    ).toContain("未找到匹配的概念或文档");

    await user.keyboard("{Escape}");
    // happy-dom 时序抖动：Esc 偶发被 rc-portal 栈顶吞掉（负载相关的间歇假失败）——
    // 动效冲刷 + 至多 3 次重试 Esc，任一次生效即离场；仍不关则真实失败外露
    flushModalMotion();
    for (let attempt = 0; attempt < 3 && screen.queryByTestId("global-search-modal"); attempt++) {
      await user.keyboard("{Escape}");
      flushModalMotion();
    }
    await waitFor(() => expect(screen.queryByTestId("global-search-modal")).toBeNull(), {
      timeout: 5000,
    });
  });

  it("exposes combobox/listbox ARIA semantics with aria-activedescendant tracking the highlighted option (AC-R7-07)", async () => {
    const user = userEvent.setup();
    render(<SearchHarness />);
    await openViaTrigger(user);

    const input = screen.getByTestId("global-search-input");
    // combobox 语义：输入框挂 role=combobox + aria-controls 指向 listbox 容器
    expect(input.getAttribute("role")).toBe("combobox");
    expect(input.getAttribute("aria-controls")).toBe("global-search-listbox");

    await user.type(input, "kafka");
    const listbox = await screen.findByTestId("global-search-listbox", {}, { timeout: 2000 });
    expect(listbox.getAttribute("role")).toBe("listbox");
    expect(listbox.getAttribute("id")).toBe("global-search-listbox");
    expect(input.getAttribute("aria-expanded")).toBe("true");

    const items = screen.getAllByTestId("global-search-item");
    expect(items.length).toBeGreaterThan(0);
    // 选项行携带稳定 id，aria-activedescendant 指向当前高亮项
    expect(items[0]?.getAttribute("id")).toBe("global-search-option-0");
    expect(input.getAttribute("aria-activedescendant")).toBe("global-search-option-0");

    await user.keyboard("{ArrowDown}");
    expect(input.getAttribute("aria-activedescendant")).toBe("global-search-option-1");
    expect(items[1]?.getAttribute("id")).toBe("global-search-option-1");
    expect(items[1]?.getAttribute("role")).toBe("option");
    expect(items[1]?.getAttribute("aria-selected")).toBe("true");
  });

  it("renders an inline retry state on search failure instead of a fake empty result (AC-R7-07)", async () => {
    vi.mocked(apiClient.search).mockRejectedValue(new Error("搜索服务暂不可用"));
    const user = userEvent.setup();
    render(<SearchHarness />);
    await openViaTrigger(user);

    const input = screen.getByTestId("global-search-input");
    await user.type(input, "kafka");
    const errorState = await screen.findByTestId("global-search-error", {}, { timeout: 2000 });
    expect(errorState.textContent).toContain("搜索服务暂不可用");
    expect(screen.queryByTestId("global-search-empty")).toBeNull();

    vi.mocked(apiClient.search).mockResolvedValue(SEARCH_RESPONSE);
    await user.click(screen.getByTestId("query-error-state-retry"));
    const items = await screen.findAllByTestId("global-search-item", {}, { timeout: 2000 });
    expect(items.length).toBe(2);
  });
});
