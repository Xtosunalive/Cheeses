import {
  buildConceptsQueryParams,
  resolveGroupDomainNames,
} from "@/features/glossary/useConceptsOverviewState";
import type { ConceptGroup } from "@cheeses/shared";
import { describe, expect, it } from "vitest";

describe("useConceptsOverviewState pure helpers (zero DB/scan)", () => {
  it("omits server group_by for local group dimensions and trims query", () => {
    expect(
      buildConceptsQueryParams({
        status: "certified",
        selectedTag: "",
        domainId: "dom-1",
        groupBy: "type",
        searchText: "  hello  ",
      }),
    ).toEqual({
      status: "certified",
      tag: undefined,
      domain_id: "dom-1",
      q: "hello",
    });

    expect(
      buildConceptsQueryParams({
        status: "all",
        selectedTag: "arch",
        groupBy: "dir",
        searchText: "",
      }),
    ).toEqual({
      status: "all",
      tag: "arch",
      group_by: "dir",
      q: undefined,
    });
  });

  it("extracts domain id to label map from domain-jump groups", () => {
    const groups: ConceptGroup[] = [
      {
        key: "d1",
        label: "工程域",
        count: 2,
        items: [],
        jump: { kind: "domain", domain_id: "dom-1" },
      },
      {
        key: "dir1",
        label: "notes/",
        count: 1,
        items: [],
      },
    ];
    expect(resolveGroupDomainNames(groups).get("dom-1")).toBe("工程域");
    expect(resolveGroupDomainNames(groups).size).toBe(1);
  });
});
