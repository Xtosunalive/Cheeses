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

  it("strips English stopwords/contractions and builds relaxed OR for multi-term English and mixed queries (#336)", () => {
    const en = parsePassageQuery("When did Caroline's group go to the LGBTQ support?", false);
    expect(en.exactTokens).toEqual([]);
    expect(en.latinTerms).toEqual(["caroline", "group", "go", "lgbtq", "support"]);
    expect(en.strictExpr).toBe('"caroline" "group" "go" "lgbtq" "support"*');
    // 2 字符实词不加 * 前缀通配，≥3 字符加 * 支持词形前缀匹配
    expect(en.relaxedExpr).toBe('"caroline"* OR "group"* OR "go" OR "lgbtq"* OR "support"*');
    expect(en.matchTerms).toEqual(["caroline", "group", "go", "lgbtq", "support"]);

    // 单元英文查询不生成多余宽松 OR
    const single = parsePassageQuery("Kafka", false);
    expect(single.latinTerms).toEqual(["kafka"]);
    expect(single.relaxedExpr).toBe("");

    // 纯停用词查询回退保留原词，避免空表达式；1-2 字符拉丁末词不加 * 通配
    const allStops = parsePassageQuery("What is it?", false);
    expect(allStops.strictExpr).toBe('"what" "is" "it"');
    expect(allStops.latinTerms).toEqual([]);
    expect(allStops.relaxedExpr).toBe("");

    // 1-2 字符拉丁末词（含 snake_case 末段）不追加 *，防 What is AI? / What is C? / ai_c 全库前缀误配
    expect(parsePassageQuery("What is AI?", false).strictExpr).toBe('"ai"');
    expect(parsePassageQuery("What is C?", false).strictExpr).toBe('"c"');
    expect(parsePassageQuery("How to use AI?", false).strictExpr).toBe('"use" "ai"');
    expect(parsePassageQuery("What is ai_c?", false).strictExpr).toBe('"ai_c"');

    // 明确否定缩写残根（didn't / doesn't）不残留在实词与严格表达式中
    const neg = parsePassageQuery("Why didn't Caroline go to the party?", false);
    expect(neg.latinTerms).toEqual(["caroline", "go", "party"]);
    expect(neg.strictExpr).toBe('"caroline" "go" "party"*');

    // 中英混合查询：去除英文停用词，同时保留中文双字与英文实词
    const mixed = parsePassageQuery("How to fix Kafka 消费积压?", false);
    expect(mixed.latinTerms).toEqual(["fix", "kafka"]);
    expect(mixed.bigrams).toEqual(["消费", "费积", "积压"]);
    expect(mixed.relaxedExpr).toContain('"fix"*');
    expect(mixed.relaxedExpr).toContain('"kafka"*');
    expect(mixed.relaxedExpr).toContain('("消" "费")');
    expect(mixed.matchTerms).toEqual(["消费积压", "fix", "kafka"]);

    // 单字符非停用词（如 C）保留在 strictExpr 与 matchTerms，但不放进宽松 OR
    const singleChar = parsePassageQuery("C language", false);
    expect(singleChar.strictExpr).toBe('"c" "language"*');
    expect(singleChar.matchTerms).toEqual(["c", "language"]);
    expect(singleChar.latinTerms).toEqual(["language"]);
    expect(singleChar.relaxedExpr).toBe("");
  });
});
