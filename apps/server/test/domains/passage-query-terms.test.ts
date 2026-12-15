import { describe, expect, it } from "vitest";
import {
  buildRelaxedOrExpr,
  extractCjkBigrams,
  parsePassageQuery,
} from "../../src/domains/passages/query-terms.js";

describe("domains/passages/query-terms (pure)", () => {
  it("extracts exact codes/versions without wildcard and disables relaxed OR when exact tokens exist", () => {
    const parsed = parsePassageQuery("Ｐ18 1.12.5 缓存雪崩", false);
    expect(parsed.exactTokens).toEqual(["p18", "1.12.5"]);
    expect(parsed.strictExpr).not.toContain("*");
    expect(parsed.relaxedExpr).toBe("");
    expect(parsed.isTutorialQuery).toBe(false);
  });

  it("extracts CJK bigrams and builds relaxed OR expression for natural Chinese queries", () => {
    expect(extractCjkBigrams("缓存雪崩")).toEqual(["缓存", "存雪", "雪崩"]);
    const parsed = parsePassageQuery("缓存雪崩", false);
    expect(parsed.exactTokens).toEqual([]);
    expect(parsed.bigrams).toEqual(["缓存", "存雪", "雪崩"]);
    expect(parsed.relaxedExpr).toContain("OR");
    expect(buildRelaxedOrExpr(["缓存", "雪崩"])).toContain("OR");
  });

  it("detects tutorial intent from query keywords (AC-R21-02) or tutorialMode flag", () => {
    for (const kw of ["教程", "入门", "指南", "怎么用", "步骤", "tutorial", "guide"]) {
      expect(parsePassageQuery(`缓存 ${kw}`, false).isTutorialQuery).toBe(true);
    }
    expect(parsePassageQuery("缓存 上手", false).isTutorialQuery).toBe(false);
    expect(parsePassageQuery("缓存", true).isTutorialQuery).toBe(true);
    expect(parsePassageQuery("缓存", false).isTutorialQuery).toBe(false);
  });
});
