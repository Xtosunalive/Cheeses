import type { AliasGlossaryEntry } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { expandQueryWithAliasGlossary } from "../../src/core/alias-glossary-expand.js";

const PROMPT: AliasGlossaryEntry = { canonical: "提示词", aliases: ["prompt"] };
const AI: AliasGlossaryEntry = { canonical: "人工智能", aliases: ["AI"] };

describe("core/alias-glossary-expand（ADR-113 别名词典双向扩展）", () => {
  it("returns empty for empty glossary, empty query, or no matching entry", () => {
    expect(expandQueryWithAliasGlossary("提示词", [])).toEqual([]);
    expect(expandQueryWithAliasGlossary("   ", [PROMPT])).toEqual([]);
    expect(expandQueryWithAliasGlossary("缓存雪崩", [PROMPT, AI])).toEqual([]);
  });

  it("expands bidirectionally between canonical and alias, reporting the form used", () => {
    expect(expandQueryWithAliasGlossary("提示词", [PROMPT])).toEqual([
      { query: "prompt", via: "prompt" },
    ]);
    expect(expandQueryWithAliasGlossary("prompt", [PROMPT])).toEqual([
      { query: "提示词", via: "提示词" },
    ]);
  });

  it("is case-insensitive on input while keeping the glossary's original casing in via", () => {
    expect(expandQueryWithAliasGlossary("AI", [AI])).toEqual([
      { query: "人工智能", via: "人工智能" },
    ]);
    expect(expandQueryWithAliasGlossary("ai", [AI])).toEqual([
      { query: "人工智能", via: "人工智能" },
    ]);
    expect(expandQueryWithAliasGlossary("人工智能", [AI])).toEqual([{ query: "ai", via: "AI" }]);
  });

  it("enforces ASCII word boundaries for detection and replacement", () => {
    expect(expandQueryWithAliasGlossary("email", [AI])).toEqual([]);
    expect(expandQueryWithAliasGlossary("ai email", [AI])).toEqual([
      { query: "人工智能 email", via: "人工智能" },
    ]);
  });

  it("keeps the rest of the query intact (no bare-alias fallback) for multi-term queries", () => {
    expect(expandQueryWithAliasGlossary("P18 提示词", [PROMPT])).toEqual([
      { query: "p18 prompt", via: "prompt" },
    ]);
  });

  it("expands each matching entry independently when a query hits multiple entries", () => {
    const result = expandQueryWithAliasGlossary("ai 提示词", [PROMPT, AI]);
    expect(result).toEqual(
      expect.arrayContaining([
        { query: "ai prompt", via: "prompt" },
        { query: "人工智能 提示词", via: "人工智能" },
      ]),
    );
    expect(result).toHaveLength(2);
  });

  it("ignores entries whose forms collapse to a single normalized form", () => {
    expect(
      expandQueryWithAliasGlossary("prompt", [{ canonical: "Prompt", aliases: ["PROMPT"] }]),
    ).toEqual([]);
  });
});
