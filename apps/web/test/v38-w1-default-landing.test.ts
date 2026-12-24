import { parseHashRoute } from "@/lib/router-codec";
import { describe, expect, it } from "vitest";

describe("v3.8 W1 default landing page (ADR-123)", () => {
  it("defaults empty and root hash routes to Search instead of Glossary", () => {
    expect(parseHashRoute("")).toEqual({ view: "search" });
    expect(parseHashRoute("#")).toEqual({ view: "search" });
    expect(parseHashRoute("#/")).toEqual({ view: "search" });
    expect(parseHashRoute("#/?q=test")).toEqual({ view: "search", q: "test" });
    expect(parseHashRoute("#/nonexistent")).toEqual({ view: "search" });
    expect(parseHashRoute("#/glossary")).toMatchObject({ view: "glossary" });
  });
});
