import type { PendingConcept } from "@cheeses/shared";
import { describe, expect, it, vi } from "vitest";
import type { RuntimeDocument } from "../../src/core/read-model.js";
import {
  removePendingProjection,
  replacePendingProjection,
  upsertPendingProjection,
  withDerivedPendingOwner,
} from "../../src/core/sqlite-pending-projection.js";

function makeDoc(id: string, authorUserId: string | null): RuntimeDocument {
  return {
    document: {
      id,
      source_root: "notes",
      relative_path: `${id}.md`,
      title: id,
      content_hash: "abc",
      acknowledged_hash: "abc",
      status: "synced",
      mount_status: "mounted",
      excluded_by_blacklist: false,
      ingested_at: "2026-01-01T00:00:00Z",
      acknowledged_at: "2026-01-01T00:00:00Z",
      author_user_id: authorUserId,
    },
    wikilinks: [],
  };
}

function makePending(key: string, docId: string, owner?: string | null): PendingConcept {
  return {
    pending_key: key,
    origin: "wikilink",
    run_id: "",
    name: key,
    certification: "pending",
    draft_summary: "",
    draft_key_points: [],
    draft_aliases: [],
    draft_properties: {},
    evidence: [
      {
        document_id: docId,
        relative_path: `${docId}.md`,
        content_hash: "abc",
        locator: "L1",
        excerpt: key,
      },
    ],
    ...(owner !== undefined ? { owner_user_id: owner } : {}),
  };
}

describe("core/sqlite-pending-projection（无数据库纯单测）", () => {
  it("withDerivedPendingOwner 缺省归属时回源首条证据文档作者", () => {
    const docs = new Map<string, RuntimeDocument>([["d1", makeDoc("d1", "u1")]]);
    expect(withDerivedPendingOwner(docs, makePending("p1", "d1")).owner_user_id).toBe("u1");
    expect(withDerivedPendingOwner(docs, makePending("p2", "d1", null)).owner_user_id).toBeNull();
  });

  it("replace / upsert / remove 同步写引擎并刷新内存镜像", () => {
    const docs = new Map<string, RuntimeDocument>([["d1", makeDoc("d1", "u1")]]);
    const pendingConcepts = new Map<string, PendingConcept>();
    let persisted: PendingConcept[] = [];
    const engine = {
      replacePendingAll: vi.fn((items: readonly PendingConcept[]) => {
        persisted = [...items];
      }),
      listAllPendingRows: vi.fn(() => persisted),
      upsertPending: vi.fn((item: PendingConcept) => {
        persisted = [...persisted.filter((x) => x.pending_key !== item.pending_key), item];
      }),
      deletePending: vi.fn((key: string) => {
        persisted = persisted.filter((x) => x.pending_key !== key);
      }),
    };
    const host = { documentsById: docs, pendingConcepts, engine };

    replacePendingProjection(host, [makePending("k1", "d1")]);
    expect(pendingConcepts.get("k1")?.owner_user_id).toBe("u1");

    upsertPendingProjection(host, makePending("k2", "d1"));
    expect(pendingConcepts.has("k2")).toBe(true);

    removePendingProjection(host, "k1");
    expect(pendingConcepts.has("k1")).toBe(false);
    expect(engine.deletePending).toHaveBeenCalledWith("k1");
  });
});
