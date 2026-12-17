import {
  buildSearchQueryKey,
  resolveActiveConceptHit,
  resolveActivePassage,
} from "@/features/search/useSearchWorkbenchSelection";
import type { PassageRecord, SearchConceptHit } from "@cheeses/shared";
import { describe, expect, it } from "vitest";

describe("useSearchWorkbenchSelection pure helpers (zero DB/scan)", () => {
  it("builds query key distinguishing tutorial mode", () => {
    expect(buildSearchQueryKey("jwt", false)).not.toBe(buildSearchQueryKey("jwt", true));
  });

  it("resolves active concept hit and passage according to scope tab", () => {
    const concepts = [
      { id: "c1", name: "JWT", certification: "certified" } as SearchConceptHit,
      { id: "p1", pending_key: "pk1", name: "OAuth", certification: "pending" } as SearchConceptHit,
    ];
    const passages = [{ passage_id: "pas-1" } as PassageRecord];

    expect(resolveActiveConceptHit("all", concepts, "pk1")?.name).toBe("OAuth");
    expect(resolveActiveConceptHit("passages", concepts, "pk1")).toBeNull();
    expect(resolveActivePassage("passages", passages, "pas-1")?.passage_id).toBe("pas-1");
    expect(resolveActivePassage("concepts", passages, "pas-1")).toBeNull();
  });
});
