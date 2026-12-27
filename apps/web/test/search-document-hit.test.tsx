// @vitest-environment happy-dom
import { SearchDocumentHit } from "@/features/search/SearchDocumentHit";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setupDomShims } from "./helpers/ui-test-utils";

describe("SearchDocumentHit (M37 / 剧本 26)", () => {
  afterEach(() => {
    cleanup();
  });

  it("opens target document directly with parsed locator line when present", async () => {
    setupDomShims();
    const onOpenDocument = vi.fn();
    const user = userEvent.setup();

    render(
      <SearchDocumentHit
        hit={{
          id: "doc-blue",
          source_root: "vault",
          relative_path: "notes/蓝色便签.md",
          title: "蓝色便签",
          snippet: "胶卷已送洗",
          locator: "L3",
        }}
        onOpenDocument={onOpenDocument}
      />,
    );

    expect(screen.getByText("蓝色便签")).toBeTruthy();
    expect(screen.getByText("notes/蓝色便签.md")).toBeTruthy();
    expect(screen.getByText("L3")).toBeTruthy();

    await user.click(screen.getByTestId("search-document-hit-doc-blue"));
    expect(onOpenDocument).toHaveBeenCalledWith("doc-blue", 3);
  });

  // v3.14 W2 (#274) 回归：搜索结果行号沿用检索侧实时投影的 `hit.locator`，
  // 文首插行后投影已是新行号，点击打开 / 高亮必须传该新行号，不另建锚定实现。
  it("passes the realtime projected line through for opening and highlighting", async () => {
    setupDomShims();
    const onOpenDocument = vi.fn();
    const user = userEvent.setup();

    render(
      <SearchDocumentHit
        hit={{
          id: "doc-shift",
          source_root: "vault",
          relative_path: "notes/arch.md",
          title: "架构说明",
          snippet: "所有正式知识落盘经单一串行队列原子执行。",
          locator: "L5",
        }}
        onOpenDocument={onOpenDocument}
      />,
    );

    expect(screen.getByText("L5")).toBeTruthy();
    await user.click(screen.getByTestId("search-document-hit-doc-shift"));
    expect(onOpenDocument).toHaveBeenCalledWith("doc-shift", 5);
  });
});
