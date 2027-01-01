import type { AliasGlossaryEntry } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import {
  type ConceptAliasRecord,
  MAX_ALIAS_EXPANSIONS,
  expandQueryWithAliasGlossary,
  expandQueryWithAliases,
} from "../../src/core/alias-glossary-expand.js";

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
    expect(expandQueryWithAliasGlossary("ai ai-ops", [AI])).toEqual([
      { query: "人工智能 ai-ops", via: "人工智能" },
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

  it("expands active certified valid concept aliases, filters ineligible ones, and invalidates cache on update (#318)", () => {
    const concepts = new Map<string, ConceptAliasRecord>([
      [
        "c-1",
        {
          concept: {
            id: "c-1",
            name: "容器编排",
            aliases: ["K8s", "Kubernetes"],
            lifecycle: "active",
            certification: "certified",
            format_status: "valid",
          },
        },
      ],
      [
        "c-pending",
        {
          concept: {
            id: "c-pending",
            name: "未确认词",
            aliases: ["draft-alias"],
            lifecycle: "active",
            certification: "pending",
            format_status: "valid",
          },
        },
      ],
      [
        "c-archived",
        {
          concept: {
            id: "c-archived",
            name: "已归档词",
            aliases: ["old-alias"],
            lifecycle: "archived",
            certification: "certified",
            format_status: "valid",
          },
        },
      ],
    ]);

    expect(expandQueryWithAliases("k8s 集群", [], concepts)).toEqual([
      { query: "容器编排 集群", via: "容器编排", source: "k8s" },
      { query: "kubernetes 集群", via: "Kubernetes", source: "k8s" },
    ]);
    expect(expandQueryWithAliases("draft-alias", [], concepts)).toEqual([]);
    expect(expandQueryWithAliases("old-alias", [], concepts)).toEqual([]);

    // 更新概念别名后，缓存立即失效并生效
    concepts.set("c-1", {
      concept: {
        ...concepts.get("c-1")!.concept,
        aliases: ["K8s", "Kubernetes", "云原生调度"],
      },
    });
    expect(expandQueryWithAliases("云原生调度", [], concepts)).toEqual(
      expect.arrayContaining([{ query: "容器编排", via: "容器编排", source: "云原生调度" }]),
    );
  });

  it("deduplicates overlapping glossary/concept aliases and enforces MAX_ALIAS_EXPANSIONS cap (#318)", () => {
    const concepts = new Map<string, ConceptAliasRecord>();
    for (let i = 0; i < 20; i += 1) {
      concepts.set(`c-${String(i).padStart(2, "0")}`, {
        concept: {
          id: `c-${String(i).padStart(2, "0")}`,
          name: `目标概念${i}`,
          aliases: ["共享缩写"],
          lifecycle: "active",
          certification: "certified",
          format_status: "valid",
        },
      });
    }
    const overlapGlossary: AliasGlossaryEntry[] = [
      { canonical: "目标概念0", aliases: ["共享缩写"] },
    ];
    const result = expandQueryWithAliases("共享缩写", overlapGlossary, concepts);
    expect(result).toHaveLength(MAX_ALIAS_EXPANSIONS);
    expect(result[0]).toEqual({ query: "目标概念0", via: "目标概念0", source: "共享缩写" });
    expect(new Set(result.map((r) => r.query)).size).toBe(MAX_ALIAS_EXPANSIONS);
  });
});
