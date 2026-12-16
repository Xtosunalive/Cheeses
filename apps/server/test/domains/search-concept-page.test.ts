import type { PendingConcept } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import type { RuntimeConcept } from "../../src/core/read-model.js";
import { paginateConceptSearch } from "../../src/domains/search/concept-page.js";

function makeActiveConcept(id: string, name: string): RuntimeConcept {
  return {
    concept: {
      id,
      name,
      aliases: [],
      summary: `${name} 简介`,
      key_points: [],
      tags: [],
      domain_ids: ["d0000001-0000-4000-8000-000000000001"],
      certification: "certified",
      ontology_version: 1,
      properties: {},
      evidence: [],
      lifecycle: "active",
      format_status: "valid",
      note_path: `concepts/${id}.md`,
      created_by_user_id: null,
    },
    file_sha256: "sha",
    free_body_markdown: "",
    has_key_points_heading: false,
  };
}

function makePending(key: string, name: string, ownerUserId: string | null): PendingConcept {
  return {
    pending_key: key,
    origin: "wikilink",
    run_id: "",
    name,
    certification: "pending",
    draft_summary: "",
    draft_key_points: [],
    draft_aliases: [],
    draft_properties: {},
    evidence: [],
    owner_user_id: ownerUserId,
  };
}

describe("domains/search/concept-page（无数据库纯单测）", () => {
  it("合并已确认概念与可见候选、过滤他人私有候选并支持完整翻页", () => {
    const conceptsById = new Map<string, RuntimeConcept>([
      ["c1", makeActiveConcept("c1", "打印队列")],
      ["c2", makeActiveConcept("c2", "打印队列重试")],
    ]);
    const pendingConcepts = new Map<string, PendingConcept>([
      ["pk-alice", makePending("pk-alice", "打印队列告警", "user-alice")],
      ["pk-bob", makePending("pk-bob", "打印队列私有", "user-bob")],
    ]);
    const store = {
      conceptsById,
      pendingConcepts,
      getMeta: () => ({ currentOntologyVersion: 2, lastSyncedAt: "2026-04-01T00:00:00Z" }),
      getOntology: () => ({ alias_glossary: [{ canonical: "打印队列", aliases: ["出票队列"] }] }),
      matchConceptIdsFts: (_q: string, limit: number, offset = 0) =>
        ["c1", "c2"].slice(offset, offset + limit),
    };
    const alice = { user_id: "user-alice", system_role: "contributor" as const };

    const p1 = paginateConceptSearch({
      store,
      q: "打印队列",
      limit: 2,
      libraryId: "lib-1",
      actor: alice,
    });
    expect(p1.total).toBe(3);
    expect(p1.items.map((x) => x.id)).toEqual(["c1", "c2"]);
    expect(p1.next_cursor).toBeTruthy();

    const p2 = paginateConceptSearch({
      store,
      q: "打印队列",
      limit: 2,
      cursor: p1.next_cursor ?? undefined,
      libraryId: "lib-1",
      actor: alice,
    });
    expect(p2.total).toBe(3);
    expect(p2.items.map((x) => x.id)).toEqual(["pk-alice"]);
    expect(p2.next_cursor).toBeNull();
  });
});
