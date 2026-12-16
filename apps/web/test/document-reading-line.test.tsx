// @vitest-environment happy-dom
import { DocumentReadingLine } from "@/features/sources/DocumentReadingLine";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setupDomShims } from "./helpers/ui-test-utils";

describe("DocumentReadingLine (M37 Step 0 pure split)", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders line numbers, code styling, and highlight attributes cleanly", () => {
    setupDomShims();
    const { rerender, container } = render(
      <DocumentReadingLine
        lineNo={12}
        isCodeLine={false}
        nodes={["普通正文内容"]}
        matchedActiveColorIndex={null}
        isFocusedLine={false}
        showLineNumbers={false}
      />,
    );
    const lineDiv = container.querySelector('[data-line-no="12"]');
    expect(lineDiv).toBeTruthy();
    expect(lineDiv?.getAttribute("data-highlighted")).toBeNull();
    expect(screen.queryByText("12")).toBeNull();

    rerender(
      <DocumentReadingLine
        lineNo={12}
        isCodeLine={true}
        nodes={["const x = 1;"]}
        matchedActiveColorIndex={null}
        isFocusedLine={true}
        showLineNumbers={true}
      />,
    );
    const highlighted = container.querySelector('[data-line-no="12"]');
    expect(highlighted?.getAttribute("data-code-line")).toBe("true");
    expect(highlighted?.getAttribute("data-highlighted")).toBe("true");
    expect(screen.getByText("12")).toBeTruthy();
  });
});
