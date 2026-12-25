import { type Concept, DEFAULT_DOMAIN_ID, type SourceDocument } from "@cheeses/shared";
import { describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../../../src/core/loader-truth.js";
import { buildRejectionDecision } from "../../../src/core/normalize.js";
import { RemarkWikilinkDiscoverer } from "../../../src/domains/discovery/remark-wikilink-discoverer.js";

function makeDoc(
  id: string,
  relativePath: string,
  content: string,
  hashOverride?: string,
): SourceDocument {
  const hash = hashOverride ?? sha256Hex(content);
  const now = "2026-12-17T00:00:00Z";
  return {
    id,
    relative_path: relativePath,
    title: relativePath,
    content_hash: hash,
    acknowledged_hash: hash,
    status: "synced",
    source_root: "default",
    mount_status: "mounted",
    excluded_by_blacklist: false,
    ingested_at: now,
    acknowledged_at: now,
  };
}

function makeCertifiedConcept(id: string, name: string): Concept {
  return {
    id,
    domain_ids: [DEFAULT_DOMAIN_ID],
    name,
    aliases: [],
    summary: `${name} 简介`,
    key_points: [`${name} 要点`],
    properties: {},
    tags: [],
    evidence: [],
    certification: "certified",
    format_status: "valid",
    note_path: `concepts/${name}-${id}.md`,
    lifecycle: "active",
    ontology_version: 1,
  };
}

describe("F8 AST wikilink cache & behavioral invariants", () => {
  it("reuses cached extraction on same (id, content_hash), updates moved relative_path, and re-evaluates concepts/decisions", () => {
    const discoverer = new RemarkWikilinkDiscoverer();
    const extractSpy = vi.spyOn(discoverer, "extractWikilinks");
    const content = "讨论 [[Alpha]] 与 [[Beta]] 的关系。";
    const doc = makeDoc("doc-1", "notes/old.md", content);

    // 1. 预热
    const first = discoverer.discover({
      documents: [{ document: doc, content_markdown: content }],
      certifiedConcepts: [],
      decisions: [],
    });
    expect(extractSpy).toHaveBeenCalledTimes(1);
    expect(first.pendingConcepts.map((p) => p.name).sort()).toEqual(["Alpha", "Beta"]);

    // 2. 正文与哈希不变、文档改名移动 + 新增同名认证概念 + 驳回 Beta -> 命中缓存不重解析，仍按当前路径/概念/决策重算
    const movedDoc = makeDoc("doc-1", "archive/new.md", content, doc.content_hash);
    const second = discoverer.discover({
      documents: [{ document: movedDoc, content_markdown: content }],
      certifiedConcepts: [makeCertifiedConcept("c1", "Alpha"), makeCertifiedConcept("c2", "Alpha")],
      decisions: [
        buildRejectionDecision("Beta", "doc-1", doc.content_hash, "2026-12-17T00:01:00Z"),
      ],
    });
    expect(extractSpy).toHaveBeenCalledTimes(1);
    const docRes = second.documents.get("doc-1")!;
    expect(docRes.ambiguous_wikilinks).toHaveLength(1);
    expect(docRes.ambiguous_wikilinks[0]?.target).toBe("Alpha");
    expect(second.pendingConcepts).toEqual([]);

    // 3. 正文改动使 content_hash 变化 -> 缓存失效，重新提取并刷新路径
    const updatedContent = "仅保留 [[Gamma]]。";
    const updatedDoc = makeDoc("doc-1", "archive/new.md", updatedContent);
    const third = discoverer.discover({
      documents: [{ document: updatedDoc, content_markdown: updatedContent }],
      certifiedConcepts: [],
      decisions: [],
    });
    expect(extractSpy).toHaveBeenCalledTimes(2);
    expect(third.pendingConcepts[0]?.evidence[0]?.relative_path).toBe("archive/new.md");
  });

  it("updates pending concept evidence relative_path on cache hit when only path moves (same id, content, hash)", () => {
    const discoverer = new RemarkWikilinkDiscoverer();
    const extractSpy = vi.spyOn(discoverer, "extractWikilinks");
    const content = "讨论 [[MovedConcept]] 的证据路径。";
    const docBefore = makeDoc("doc-move", "notes/before.md", content);

    const first = discoverer.discover({
      documents: [{ document: docBefore, content_markdown: content }],
      certifiedConcepts: [],
      decisions: [],
    });
    expect(extractSpy).toHaveBeenCalledTimes(1);
    expect(first.pendingConcepts).toHaveLength(1);
    expect(first.pendingConcepts[0]?.evidence[0]?.relative_path).toBe("notes/before.md");

    const docAfter = makeDoc("doc-move", "archive/after.md", content, docBefore.content_hash);
    const second = discoverer.discover({
      documents: [{ document: docAfter, content_markdown: content }],
      certifiedConcepts: [],
      decisions: [],
    });
    expect(extractSpy).toHaveBeenCalledTimes(1);
    expect(second.pendingConcepts).toHaveLength(1);
    expect(second.pendingConcepts[0]?.name).toBe("MovedConcept");
    expect(second.pendingConcepts[0]?.evidence[0]?.relative_path).toBe("archive/after.md");
  });

  it("skips cache when content_hash is empty and clears cache at 5000 entries", () => {
    const discoverer = new RemarkWikilinkDiscoverer();
    const extractSpy = vi.spyOn(discoverer, "extractWikilinks");
    const content = "[[Delta]]";

    // 空哈希永不复用
    const emptyHashDoc = makeDoc("empty-doc", "notes/empty.md", content, "");
    discoverer.discover({
      documents: [{ document: emptyHashDoc, content_markdown: content }],
      certifiedConcepts: [],
      decisions: [],
    });
    discoverer.discover({
      documents: [{ document: emptyHashDoc, content_markdown: content }],
      certifiedConcepts: [],
      decisions: [],
    });
    expect(extractSpy).toHaveBeenCalledTimes(2);

    // 5000 条上限清缓存验证
    extractSpy.mockClear();
    const docs = Array.from({ length: 5001 }, (_, i) => ({
      document: makeDoc(`d-${i}`, `notes/${i}.md`, content, `hash-${i}`),
      content_markdown: content,
    }));
    discoverer.discover({ documents: docs, certifiedConcepts: [], decisions: [] });
    expect(extractSpy).toHaveBeenCalledTimes(5001);

    // d-0 在第 5001 条触发 clear() 后已被逐出，再次 discover 必须重算
    discoverer.discover({
      documents: [docs[0]!],
      certifiedConcepts: [],
      decisions: [],
    });
    expect(extractSpy).toHaveBeenCalledTimes(5002);
  });

  it("re-evaluates isDocumentLinkTarget predicate even when AST extraction cache hits", () => {
    const discoverer = new RemarkWikilinkDiscoverer();
    const extractSpy = vi.spyOn(discoverer, "extractWikilinks");
    const content = "参考 [[TargetNote]] 与 [[RealConcept]]。";
    const doc = makeDoc("doc-pred", "notes/a.md", content);

    const first = discoverer.discover({
      documents: [{ document: doc, content_markdown: content }],
      certifiedConcepts: [],
      decisions: [],
      isDocumentLinkTarget: () => false,
    });
    expect(extractSpy).toHaveBeenCalledTimes(1);
    expect(first.pendingConcepts.map((p) => p.name).sort()).toEqual(["RealConcept", "TargetNote"]);

    const second = discoverer.discover({
      documents: [{ document: doc, content_markdown: content }],
      certifiedConcepts: [],
      decisions: [],
      isDocumentLinkTarget: (_src, target) => target === "TargetNote",
    });
    expect(extractSpy).toHaveBeenCalledTimes(1);
    expect(second.pendingConcepts.map((p) => p.name)).toEqual(["RealConcept"]);
  });
});
