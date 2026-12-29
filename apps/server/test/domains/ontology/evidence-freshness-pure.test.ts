import type { Evidence } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import type {
  EvaluateEvidenceFreshnessInput,
  EvaluatedEvidenceFreshness,
} from "../../../src/domains/ontology/evidence-freshness-pure.js";
import {
  aggregateConceptFreshness,
  evaluateEvidenceFreshnessPure,
  parseLocatorLineNo,
} from "../../../src/domains/ontology/evidence-freshness-pure.js";

const BASE_EV: Evidence = {
  document_id: "doc-1",
  relative_path: "arch/queue.md",
  content_hash: "hash-v1",
  locator: "L3",
  excerpt: "所有正式知识落盘经单一串行队列原子执行。",
};

/** 按文档已变更（哈希不一致）的场景评估，省去每个用例重复的样板。 */
function evaluateChanged(
  evidence: Evidence,
  docLines: readonly string[],
): EvaluatedEvidenceFreshness {
  const input: EvaluateEvidenceFreshnessInput = {
    evidence,
    docExists: true,
    docContentHash: "hash-v2",
    docLines,
  };
  return evaluateEvidenceFreshnessPure(input);
}

describe("evidence-freshness-pure: locator / deleted / hash (zero I/O, ADR-134)", () => {
  it("parses locator line numbers safely", () => {
    expect(parseLocatorLineNo("L12")).toBe(12);
    expect(parseLocatorLineNo("l7")).toBe(7);
    expect(parseLocatorLineNo("42")).toBe(42);
    expect(parseLocatorLineNo("L0")).toBeNull();
    expect(parseLocatorLineNo("invalid")).toBeNull();
  });

  it("returns source_deleted when source document does not exist", () => {
    const res = evaluateEvidenceFreshnessPure({ evidence: BASE_EV, docExists: false });
    expect(res.status).toBe("source_deleted");
    expect(res.resolvedLocator).toBeUndefined();
    expect(res.diff?.current_excerpt).toBeNull();
    expect(res.diff?.current_locator).toBeNull();
  });

  it("returns fresh with original locator when content_hash matches without reading lines", () => {
    const res = evaluateEvidenceFreshnessPure({
      evidence: BASE_EV,
      docExists: true,
      docContentHash: "hash-v1",
    });
    expect(res.status).toBe("fresh");
    expect(res.resolvedLocator).toBe("L3");
    expect(res.diff).toBeUndefined();
  });

  it("returns source_changed without old-line fallback when changed source has no readable lines", () => {
    const res = evaluateEvidenceFreshnessPure({
      evidence: BASE_EV,
      docExists: true,
      docContentHash: "hash-v2",
    });
    expect(res.status).toBe("source_changed");
    expect(res.resolvedLocator).toBeUndefined();
    expect(res.diff?.current_excerpt).toBeNull();
    expect(res.diff?.current_locator).toBeNull();
    expect(res.diff?.current_content_hash).toBe("hash-v2");
  });

  it("returns fresh when other lines changed and target line stays at same line", () => {
    const res = evaluateEvidenceFreshnessPure({
      evidence: BASE_EV,
      docExists: true,
      docContentHash: "hash-v2",
      docLines: ["# 标题", "", "所有正式知识落盘经单一串行队列原子执行。", "新增末尾备注"],
    });
    expect(res.status).toBe("fresh");
    expect(res.resolvedLocator).toBe("L3");
    expect(res.diff).toBeUndefined();
  });
});

describe("evidence-freshness-pure: three-level matching (ADR-134)", () => {
  it("Level 1: resolves unique shifted line via exact trimmed line match", () => {
    const res = evaluateChanged(BASE_EV, [
      "# 标题",
      "新增导语",
      "",
      "空行",
      "  所有正式知识落盘经单一串行队列原子执行。  ",
    ]);
    expect(res.status).toBe("fresh");
    expect(res.resolvedLocator).toBe("L5");
    expect(res.diff).toBeUndefined();
  });

  it("Level 2: resolves unique shifted selection substring", () => {
    const res = evaluateChanged({ ...BASE_EV, excerpt: "单一串行队列原子执行" }, [
      "# 标题",
      "插行",
      "说明",
      "所有正式知识落盘经单一串行队列原子执行，并更新索引。",
    ]);
    expect(res.status).toBe("fresh");
    expect(res.resolvedLocator).toBe("L4");
  });

  it("Level 2: strips synthetic 300-char ellipsis (... and …) and resolves unique long paragraph shift", () => {
    const longPrefix = "甲".repeat(297);
    const fullLine = `${longPrefix}尾巴后面的真实延续正文内容`;
    for (const ellipsis of ["...", "…"]) {
      const res = evaluateChanged({ ...BASE_EV, excerpt: `${longPrefix}${ellipsis}` }, [
        "# 导语",
        "插行",
        fullLine,
      ]);
      expect(res.status).toBe("fresh");
      expect(res.resolvedLocator).toBe("L3");
    }
  });

  it("Level 2: strips synthetic ellipsis but rejects same-line twice repetition as source_changed", () => {
    const longPrefix = "乙".repeat(295);
    const line = `前缀${longPrefix}尾巴 前缀${longPrefix}尾巴`;
    const res = evaluateChanged({ ...BASE_EV, excerpt: `${longPrefix}尾巴...` }, ["# 导语", line]);
    expect(res.status).toBe("source_changed");
    expect(res.resolvedLocator).toBeUndefined();
  });

  it("Level 2: rejects same-line exact substring repetition as source_changed", () => {
    const res = evaluateChanged({ ...BASE_EV, excerpt: "单一串行队列" }, [
      "# 导语",
      "甲：单一串行队列，乙：单一串行队列。",
      "第三行",
    ]);
    expect(res.status).toBe("source_changed");
    expect(res.resolvedLocator).toBeUndefined();
  });

  it("Level 2: resolves a globally unique same-line substring hit", () => {
    const res = evaluateChanged({ ...BASE_EV, excerpt: "单一串行队列" }, [
      "# 导语",
      "甲：单一串行队列，乙：其他队列。",
      "第三行",
    ]);
    expect(res.status).toBe("fresh");
    expect(res.resolvedLocator).toBe("L2");
    expect(res.diff).toBeUndefined();
  });

  it("Level 3: rejects same-line repetition after whitespace normalization as source_changed", () => {
    const res = evaluateChanged({ ...BASE_EV, excerpt: "单一 串行队列" }, [
      "# 导语",
      "前单一\t串行队列后，再单一  串行队列。",
      "第三行",
    ]);
    expect(res.status).toBe("source_changed");
    expect(res.resolvedLocator).toBeUndefined();
  });

  it("Level 3: resolves a globally unique match after whitespace normalization", () => {
    const res = evaluateChanged({ ...BASE_EV, excerpt: "单一 串行队列" }, [
      "# 导语",
      "甲：单一\t串行队列，乙：其他队列。",
      "第三行",
    ]);
    expect(res.status).toBe("fresh");
    expect(res.resolvedLocator).toBe("L2");
    expect(res.diff).toBeUndefined();
  });

  it("Level 2: does NOT strip real trailing ellipsis when excerpt length < 295", () => {
    for (const ellipsis of ["...", "…"]) {
      const res = evaluateChanged({ ...BASE_EV, excerpt: `短句真实省略号${ellipsis}` }, [
        "# 导语",
        "短句真实省略号后面的补充内容",
      ]);
      expect(res.status).toBe("source_changed");
      expect(res.resolvedLocator).toBeUndefined();
    }
  });

  it("Level 3: resolves unique match after whitespace normalization", () => {
    const res = evaluateChanged({ ...BASE_EV, excerpt: "所有正式知识   落盘经单一串行队列" }, [
      "# 标题",
      "插行",
      "本段约定：所有正式知识\t 落盘经单一串行队列 原子执行。",
    ]);
    expect(res.status).toBe("fresh");
    expect(res.resolvedLocator).toBe("L3");
  });
});

describe("evidence-freshness-pure: duplicates / rewrite / aggregation (ADR-134)", () => {
  it("rejects duplicate hits across all levels as source_changed without guessing nearest line", () => {
    // Level 1 duplicate
    const dup1 = evaluateChanged(BASE_EV, [
      "# 标题",
      "所有正式知识落盘经单一串行队列原子执行。",
      "中间行",
      "所有正式知识落盘经单一串行队列原子执行。",
    ]);
    expect(dup1.status).toBe("source_changed");
    expect(dup1.resolvedLocator).toBeUndefined();
    expect(dup1.diff?.current_locator).toBeNull();
    expect(dup1.diff?.current_excerpt).toBeNull();
    expect(dup1.diff?.current_content_hash).toBe("hash-v2");

    // Level 2 duplicate
    const dup2 = evaluateChanged({ ...BASE_EV, excerpt: "单一串行队列" }, [
      "甲：单一串行队列。",
      "乙：单一串行队列。",
      "第三行",
    ]);
    expect(dup2.status).toBe("source_changed");
    expect(dup2.resolvedLocator).toBeUndefined();

    // Level 3 duplicate
    const dup3 = evaluateChanged({ ...BASE_EV, excerpt: "单一 串行队列" }, [
      "单一\t串行队列",
      "单一   串行队列",
      "第三行",
    ]);
    expect(dup3.status).toBe("source_changed");
    expect(dup3.resolvedLocator).toBeUndefined();
  });

  it("detects rewritten or empty excerpt as source_changed without guessing reference text", () => {
    const rewritten = evaluateChanged(BASE_EV, [
      "# 标题",
      "",
      "写入请求经串行队列与文件哈希乐观锁顺序落盘。",
    ]);
    expect(rewritten.status).toBe("source_changed");
    expect(rewritten.resolvedLocator).toBeUndefined();
    expect(rewritten.diff?.current_locator).toBeNull();
    expect(rewritten.diff?.current_excerpt).toBeNull();
    expect(rewritten.diff?.current_content_hash).toBe("hash-v2");

    const emptyExcerpt = evaluateChanged({ ...BASE_EV, excerpt: "   " }, [
      "# 标题",
      "第二行",
      "第三行",
    ]);
    expect(emptyExcerpt.status).toBe("source_changed");
    expect(emptyExcerpt.resolvedLocator).toBeUndefined();
    expect(emptyExcerpt.diff?.current_locator).toBeNull();
    expect(emptyExcerpt.diff?.current_excerpt).toBeNull();
  });

  it("aggregates concept freshness with severity source_deleted > source_changed > fresh", () => {
    expect(aggregateConceptFreshness(["fresh", "fresh"])).toBe("fresh");
    expect(aggregateConceptFreshness(["fresh", "source_changed"])).toBe("source_changed");
    expect(aggregateConceptFreshness(["source_changed", "source_deleted"])).toBe("source_deleted");
    expect(aggregateConceptFreshness([])).toBe("fresh");
  });
});
