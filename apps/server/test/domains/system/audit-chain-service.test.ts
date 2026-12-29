import type { AuthContext } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import type { AuditChainManager } from "../../../src/core/audit-chain.js";
import type { ReadModelStore } from "../../../src/core/read-model.js";
import { AuditChainService } from "../../../src/domains/system/audit-chain-service.js";

function entry(targetRef: string, actorUserId: string) {
  return {
    seq: targetRef.length,
    prev_hash: "prev",
    entry_hash: "entry",
    actor_user_id: actorUserId,
    actor_role: "contributor",
    action_id: "concept.update",
    risk_tier: "L1",
    target_ref: targetRef,
    outcome: "ok",
    detail_summary: "更新概念",
    created_at: "2026-12-29T10:00:00Z",
  };
}

const rows = [
  entry("later-invisible", "someone-else"),
  entry("concept-domain-a", "steward-1"),
  entry("concept-domain-b", "steward-1"),
  entry("concept-domain-a", "contributor-1"),
  entry("unresolved-target", "contributor-1"),
];

const store = {
  getConceptById: (id: string) =>
    id === "concept-domain-a" || id === "concept-domain-b"
      ? { concept: { domain_ids: [id === "concept-domain-a" ? "domain-a" : "domain-b"] } }
      : undefined,
  getRelationById: () => undefined,
  documentsById: new Map(),
};

const service = new AuditChainService(
  { listAllEntries: () => rows } as unknown as AuditChainManager,
  store as unknown as ReadModelStore,
);

const owner = {
  kind: "user",
  account_id: "owner",
  user_id: "owner",
  system_role: "owner",
  steward_domain_ids: [],
} as AuthContext;

const steward = {
  kind: "user",
  account_id: "steward",
  user_id: "steward-1",
  system_role: "contributor",
  steward_domain_ids: ["domain-a"],
} as AuthContext;

const contributor = {
  kind: "user",
  account_id: "contributor",
  user_id: "contributor-1",
  system_role: "contributor",
  steward_domain_ids: [],
} as AuthContext;

describe("AuditChainService role-scoped operation entries", () => {
  it("shows all entries to Owner, own domain entries to Steward, and own actions to Contributor", () => {
    expect(service.listOperationEntries({ limit: 50 }, owner)).toMatchObject({
      scope: "owner_all",
      total: 5,
    });

    const stewardView = service.listOperationEntries({ limit: 50 }, steward);
    expect(stewardView.scope).toBe("steward_domains");
    expect(stewardView.items.map((item) => item.target_ref)).toEqual([
      "concept-domain-a",
      "concept-domain-a",
    ]);

    const contributorView = service.listOperationEntries({ limit: 50 }, contributor);
    expect(contributorView.scope).toBe("actor_only");
    expect(contributorView.items.every((item) => item.actor_user_id === "contributor-1")).toBe(
      true,
    );
  });

  it("filters by role before applying the page limit", () => {
    const contributorView = service.listOperationEntries({ limit: 1 }, contributor);
    expect(contributorView.total).toBe(2);
    expect(contributorView.items.map((item) => item.target_ref)).toEqual(["concept-domain-a"]);
  });
});
