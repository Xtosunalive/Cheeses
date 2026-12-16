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
});
