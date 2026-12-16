// @vitest-environment happy-dom
import { useDocumentReferencesDirection } from "@/features/sources/useDocumentReferencesDirection";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({ getDocumentReferences: vi.fn() }));
vi.mock("@/lib/api-client-passages", () => ({ passagesApiClient: transport }));
vi.mock("@/lib/toast", () => ({ toast: { warning: vi.fn(), error: vi.fn(), info: vi.fn() } }));

function makeWrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

function refPage(docIds: string[], nextCursor: string | null = null) {
  return {
    document_id: "target-1",
    direction: "incoming" as const,
    document_count: docIds.length,
    occurrence_count: docIds.length,
    next_cursor: nextCursor,
    items: docIds.map((id) => ({
      document_id: id,
      relative_path: `notes/${id}.md`,
      title: id,
      occurrences: [
        {
          link_kind: "wikilink" as const,
          source_line: 3,
          source_column: 1,
          source_offset: 10,
          raw_target: "target",
          display_text: "target",
          excerpt: "见 [[target]]",
          subpath_kind: null,
          subpath: null,
          target_line: null,
          target_subpath_missing: false,
        },
      ],
    })),
  };
}

describe("F5 useDocumentReferencesDirection 失效自动重取与旧续页防复活", () => {
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
  });

  it("invalidateQueries 触发自动重取，并丢弃失效前在途的迟到 loadMore 响应", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    let resolveLateMore: ((value: unknown) => void) | null = null;
    let firstPageCall = 0;

    transport.getDocumentReferences.mockImplementation(
      (_docId: string, params: { cursor?: string }) => {
        if (params.cursor) {
          // 故意不监听 signal，验证 epochRef 拦截迟到旧续页响应
          return new Promise((resolve) => {
            resolveLateMore = resolve;
          });
        }
        firstPageCall += 1;
        if (firstPageCall === 1) {
          return Promise.resolve(refPage(["doc-a"], "cursor-1"));
        }
        // 失效刷新后（如删链/排除目录/权限收紧）：仅剩 doc-b
        return Promise.resolve(refPage(["doc-b"], null));
      },
    );

    const { result } = renderHook(() => useDocumentReferencesDirection("target-1", "incoming"), {
      wrapper: makeWrapper(client),
    });

    await waitFor(() => expect(result.current.state.loading).toBe(false));
    expect(result.current.state.groups.map((g) => g.document_id)).toEqual(["doc-a"]);
    expect(result.current.state.documentCount).toBe(1);

    // 发起续页请求，尚未返回前触发全量失效（模拟 changes-poller / 排除目录 / 切库）
    act(() => {
      void result.current.loadMore();
    });
    expect(resolveLateMore).not.toBeNull();

    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() =>
      expect(result.current.state.groups.map((g) => g.document_id)).toEqual(["doc-b"]),
    );

    // 失效前发出的迟到 loadMore 此时抵达：不得把旧文档 doc-stale 复活进当前列表
    await act(async () => {
      resolveLateMore?.(refPage(["doc-stale"], "cursor-2"));
    });
    expect(result.current.state.groups.map((g) => g.document_id)).toEqual(["doc-b"]);
    expect(result.current.state.documentCount).toBe(1);
    expect(result.current.state.nextCursor).toBeNull();
  });
});
