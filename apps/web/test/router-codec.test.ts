import {
  getPrimarySection,
  glossaryRouteToScope,
  glossaryScopeToRoute,
  jumpToRoute,
  parseHashRoute,
  primarySectionToRoute,
  serializeRoute,
} from "@/lib/router-codec";
import { describe, expect, it } from "vitest";

describe("router-codec (pure)", () => {
  it("keeps glossary as default landing route and round-trips /search with query", () => {
    expect(parseHashRoute("")).toEqual({
      view: "glossary",
      domain: undefined,
      pending: undefined,
      status: undefined,
      tag: undefined,
      groupBy: undefined,
      q: undefined,
    });

    const searchRoute = parseHashRoute("#/search?q=P180%20%E6%B5%8B%E8%AF%95");
    expect(searchRoute).toEqual({ view: "search", q: "P180 测试" });
    expect(serializeRoute(searchRoute)).toBe("#/search?q=P180%20%E6%B5%8B%E8%AF%95");
    expect(getPrimarySection(searchRoute)).toBe("search");
    expect(primarySectionToRoute("search")).toEqual({ view: "search" });
  });

  it("parses and serializes source-detail line and origin concept params", () => {
    const parsed = parseHashRoute("#/sources/doc-1?line=42&from_concept=c1&from_name=Alpha");
    expect(parsed).toEqual({
      view: "source-detail",
      documentId: "doc-1",
      line: 42,
      fromConceptId: "c1",
      fromConceptName: "Alpha",
    });
    expect(serializeRoute(parsed)).toBe("#/sources/doc-1?line=42&from_concept=c1&from_name=Alpha");
    expect(getPrimarySection(parsed)).toBe("sources");
  });

  it("falls back invalid settings panel to models and maps concept group jumps", () => {
    expect(parseHashRoute("#/settings/nonexistent")).toEqual({
      view: "settings",
      panel: "models",
    });
    expect(jumpToRoute({ kind: "domain", domain_id: "dom-1" })).toEqual({
      view: "glossary",
      domain: "dom-1",
    });
    expect(jumpToRoute({ kind: "dir", dir_prefix: "notes/" })).toEqual({
      view: "sources",
      dir: "notes/",
    });
    expect(jumpToRoute({ kind: "file", doc_id: "doc-9" })).toEqual({
      view: "source-detail",
      documentId: "doc-9",
    });
  });

  it("maps glossary scope to route and back", () => {
    const route = glossaryScopeToRoute({
      scope: { kind: "pending" },
      status: "pending",
      tag: "arch",
      groupBy: "dir",
      q: "  term  ",
    });
    expect(route).toEqual({
      view: "glossary",
      pending: true,
      status: "pending",
      tag: "arch",
      groupBy: "dir",
      q: "term",
    });
    if (route.view === "glossary") {
      expect(glossaryRouteToScope(route)).toEqual({ kind: "pending" });
    }
  });
});
