import { parseLocatorLine, resolveEffectiveLocator } from "@/lib/locator-label";
import { formatLocatorLabel } from "@/lib/obsidian";
import { describe, expect, it } from "vitest";

describe("v3.14 W2 (#274) locator-label pure helpers (UI-R5-01)", () => {
  it("parses L<n> / <n> locators and rejects malformed input", () => {
    expect(parseLocatorLine("L244")).toBe(244);
    expect(parseLocatorLine("243")).toBe(243);
    expect(parseLocatorLine(" l7 ")).toBe(7);
    expect(parseLocatorLine("L0")).toBeUndefined();
    expect(parseLocatorLine("L12-L15")).toBeUndefined();
    expect(parseLocatorLine("")).toBeUndefined();
    expect(parseLocatorLine(undefined)).toBeUndefined();
    expect(parseLocatorLine(null)).toBeUndefined();
    expect(parseLocatorLine(" L007 ")).toBe(7);
    expect(formatLocatorLabel(" l007 ")).toBe("L007");
    expect(formatLocatorLabel("L0")).toBe("L0");
    expect(formatLocatorLabel("L2-L5")).toBe("L2-L5");
  });

  it("uses resolved line and appends the signed initial-position hint only when shifted", () => {
    const shifted = resolveEffectiveLocator({ locator: "L243", resolved_locator: "L244" });
    expect(shifted).toEqual({
      lineNo: 244,
      label: "第 244 行（初始位置：第 243 行）",
      shifted: true,
    });

    const same = resolveEffectiveLocator({ locator: "L10", resolved_locator: "L10" });
    expect(same).toEqual({ lineNo: 10, label: "第 10 行", shifted: false });

    const noAnchor = resolveEffectiveLocator({ locator: "L10" });
    expect(noAnchor).toEqual({ lineNo: 10, label: "第 10 行", shifted: false });
  });

  it("keeps the original locator as the initial-position hint when unresolved or unparsable", () => {
    const duplicate = resolveEffectiveLocator({ locator: "L4" });
    expect(duplicate.lineNo).toBe(4);
    expect(duplicate.label).toBe("第 4 行");

    const unparsable = resolveEffectiveLocator({ locator: "L12-L15", resolved_locator: "L13" });
    expect(unparsable).toEqual({ lineNo: 13, label: "第 13 行", shifted: false });

    const none = resolveEffectiveLocator({ locator: "section-2" });
    expect(none).toEqual({ lineNo: undefined, label: "", shifted: false });
  });
});
