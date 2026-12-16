// @vitest-environment happy-dom
import { useSearchWorkbench } from "@/features/search/useSearchWorkbench";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({
  searchScoped: vi.fn(),
  searchPassages: vi.fn(),
}));

vi.mock("@/lib/api-client-passages", () => ({ passagesApiClient: transport }));
vi.mock("@/lib/api-client", () => ({ apiClient: {} }));
vi.mock("@/lib/query-keys", () => ({ queryKeys: { conceptDetail: () => [], domains: [] } }));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({}) }));
vi.mock("@/lib/toast", () => ({ toast: { warning: vi.fn(), error: vi.fn() } }));

interface DeferredRequest {
  readonly q: string;
  readonly signal: AbortSignal;
  readonly resolve: (value: unknown) => void;
  readonly reject: (err: Error) => void;
}

function createRequestQueue(): DeferredRequest[] {
  const requests: DeferredRequest[] = [];
  // 故意不监听 signal，强制迟到的成功/失败响应抵达真实 Hook，验证 epoch 守卫。
  const enqueue = ({ q }: { q: string }, { signal }: { signal: AbortSignal }) =>
    new Promise((resolve, reject) => {
      requests.push({ q, signal, resolve, reject });
    });
  transport.searchScoped.mockImplementation(enqueue);
  transport.searchPassages.mockImplementation(enqueue);
  return requests;
}

const scopedPage = (id: string) => ({
  documents: [{ id }],
  concepts: [],
  documents_next_cursor: `${id}d`,
  concepts_next_cursor: `${id}c`,
});

const passagePage = (id: string) => ({
  items: [{ passage_id: id }],
  next_cursor: `${id}p`,
});

function expectSettledOnB(state: ReturnType<typeof useSearchWorkbench>) {
  expect([
    state.debouncedQuery,
    state.documents.map((d) => d.id),
    state.passages.map((p) => p.passage_id),
  ]).toEqual(["B", ["B"], ["B"]]);
  expect([state.documentsNextCursor, state.conceptsNextCursor, state.nextCursor]).toEqual([
    "Bd",
    "Bc",
    "Bp",
  ]);
  expect([
    state.error,
    state.loading,
    state.cursorInvalidated,
    state.documentsLoadingMore,
    state.conceptsLoadingMore,
    state.loadingMore,
  ]).toEqual([null, false, false, false, false, false]);
}

describe("useSearchWorkbench 慢响应防覆盖回归（#126 / #132）", () => {
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
  });

  for (const failure of [false, true]) {
    it(failure ? "A 晚于 B 失败不覆盖 B 状态" : "A 晚于 B 成功不覆盖 B 状态", async () => {
      const q = createRequestQueue();
      const { result, rerender } = renderHook((term: string) => useSearchWorkbench(term), {
        initialProps: "A",
      });
      rerender("B");

      expect(q.map((x) => x.q)).toEqual(["A", "A", "B", "B"]);
      expect(q[0]?.signal.aborted && q[1]?.signal.aborted).toBe(true);

      await act(async () => {
        q[2]?.resolve(scopedPage("B"));
        q[3]?.resolve(passagePage("B"));
      });
      expectSettledOnB(result.current);

      await act(async () => {
        if (failure) {
          q[0]?.reject(new Error("A late failure"));
        } else {
          q[0]?.resolve(scopedPage("A"));
        }
        q[1]?.resolve(passagePage("A"));
      });
      expectSettledOnB(result.current);
    });
  }

  it("三类旧分页（文档/概念/原段）晚返回不追加到 B 也不触发失效态", async () => {
    const q = createRequestQueue();
    const { result, rerender } = renderHook((term: string) => useSearchWorkbench(term), {
      initialProps: "A",
    });

    await act(async () => {
      q[0]?.resolve(scopedPage("A"));
      q[1]?.resolve(passagePage("A"));
    });

    act(() => {
      void result.current.handleLoadMoreDocuments();
      void result.current.handleLoadMoreConcepts();
      void result.current.handleLoadMore();
    });
    rerender("B");

    expect(q.map((x) => x.q)).toEqual(["A", "A", "A", "A", "A", "B", "B"]);
    expect(q.slice(2, 5).every((r) => r.signal.aborted)).toBe(true);

    await act(async () => {
      q[5]?.resolve(scopedPage("B"));
      q[6]?.resolve(passagePage("B"));
    });
    expectSettledOnB(result.current);

    await act(async () => {
      q[2]?.resolve(scopedPage("A2"));
      q[3]?.resolve({ cursor_invalidated: true });
      q[4]?.resolve(passagePage("A2"));
    });
    expectSettledOnB(result.current);
  });
});
