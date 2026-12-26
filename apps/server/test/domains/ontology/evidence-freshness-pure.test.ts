import type { Evidence } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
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

describe("v3.11 W2 evidence-freshness-pure (zero I/O)", () => {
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
    expect(res.diff?.current_excerpt).toBeNull();
    expect(res.diff?.current_locator).toBeNull();
  });

  it("returns fresh when document content_hash matches without reading lines", () => {
    const res = evaluateEvidenceFreshnessPure({
      evidence: BASE_EV,
      docExists: true,
      docContentHash: "hash-v1",
    });
    expect(res.status).toBe("fresh");
    expect(res.diff).toBeUndefined();
  });

  it("returns fresh when other lines changed but target line still contains stored excerpt", () => {
    const res = evaluateEvidenceFreshnessPure({
      evidence: BASE_EV,
      docExists: true,
      docContentHash: "hash-v2",
      docLines: ["# 标题", "", "所有正式知识落盘经单一串行队列原子执行。", "新增末尾备注"],
    });
    expect(res.status).toBe("fresh");
  });

  it("detects shifted line number as source_changed with suggested new locator", () => {
    const res = evaluateEvidenceFreshnessPure({
      evidence: BASE_EV,
      docExists: true,
      docContentHash: "hash-v2",
      docLines: ["# 标题", "新增导语", "", "空行", "所有正式知识落盘经单一串行队列原子执行。"],
    });
    expect(res.status).toBe("source_changed");
    expect(res.diff?.current_locator).toBe("L5");
    expect(res.diff?.current_excerpt).toBe("所有正式知识落盘经单一串行队列原子执行。");
  });

  it("detects rewritten target line as source_changed with current line text", () => {
    const res = evaluateEvidenceFreshnessPure({
      evidence: BASE_EV,
      docExists: true,
      docContentHash: "hash-v2",
      docLines: ["# 标题", "", "写入请求经串行队列与文件哈希乐观锁顺序落盘。"],
    });
    expect(res.status).toBe("source_changed");
    expect(res.diff?.current_locator).toBe("L3");
    expect(res.diff?.current_excerpt).toBe("写入请求经串行队列与文件哈希乐观锁顺序落盘。");
  });

  it("aggregates concept freshness with severity source_deleted > source_changed > fresh", () => {
    expect(aggregateConceptFreshness(["fresh", "fresh"])).toBe("fresh");
    expect(aggregateConceptFreshness(["fresh", "source_changed"])).toBe("source_changed");
    expect(aggregateConceptFreshness(["source_changed", "source_deleted"])).toBe("source_deleted");
    expect(aggregateConceptFreshness([])).toBe("fresh");
  });
});
