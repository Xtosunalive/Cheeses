import fs from "node:fs";
import path from "node:path";
import { API_PATHS, DEFAULT_DOMAIN_ID, apiPathHelpers } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

function extractCookie(res: Response): string {
  const raw = res.headers.get("set-cookie");
  if (!raw) throw new Error("Missing set-cookie header");
  return raw.split(";")[0]!;
}

async function login(
  app: ReturnType<typeof createApp>["app"],
  username: string,
  password: string,
): Promise<string> {
  const res = await app.request(API_PATHS.AUTH_LOGIN, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  expect(res.status).toBe(200);
  return extractCookie(res);
}

describe("v2.0 M17: TALOS Risk Gate, Change Proposals, 3-Way Merge & Changes Cursor", () => {
  it("covers ADR-094 pending isolation, L1 merge, 409+proposal, 202 queue, multi-domain single-signoff, superseded 409, cursor & audit chain", async () => {
    const vault = createTempVault();
    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "required",
      bootstrapToken: "m17-boot-token",
    });
    await services.system.initializeOnBoot();

    try {
      // 1. Bootstrap Owner (alice)
      const bootRes = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          bootstrap_token: "m17-boot-token",
          username: "alice",
          password: "Password123!",
          name: "Alice Owner",
        }),
      });
      expect(bootRes.status).toBe(200);
      const ownerCookie = extractCookie(bootRes);

      // 2. Create org users: bob (Contributor), carol (Steward of domA), dave (Steward of domC)
      const syncRes = await app.request(API_PATHS.ORG_SYNC, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          format: "json",
          payload: {
            users: [
              { external_ref: "ext-bob", name: "Bob", department: "R&D", role_title: "Eng" },
              { external_ref: "ext-carol", name: "Carol", department: "R&D", role_title: "Lead" },
              { external_ref: "ext-dave", name: "Dave", department: "Ops", role_title: "Lead" },
            ],
          },
        }),
      });
      expect(syncRes.status).toBe(200);

      const usersRes = await app.request(API_PATHS.ORG_USERS, {
        headers: { cookie: ownerCookie },
      });
      const { users } = (await usersRes.json()) as {
        users: Array<{ user_id: string; name: string }>;
      };
      const bobId = users.find((u) => u.name === "Bob")!.user_id;
      const carolId = users.find((u) => u.name === "Carol")!.user_id;
      const daveId = users.find((u) => u.name === "Dave")!.user_id;

      for (const [uid, username] of [
        [bobId, "bob"],
        [carolId, "carol"],
        [daveId, "dave"],
      ] as const) {
        const accRes = await app.request(API_PATHS.ORG_ACCOUNTS, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: ownerCookie },
          body: JSON.stringify({
            user_id: uid,
            username,
            password: "Password123!",
            system_role: "contributor",
          }),
        });
        expect(accRes.status).toBe(200);
      }

      const bobCookie = await login(app, "bob", "Password123!");
      const carolCookie = await login(app, "carol", "Password123!");
      const daveCookie = await login(app, "dave", "Password123!");

      // 3. Create domains domA (steward: carol), domB (no steward), domC (steward: dave)
      const createDom = async (name: string) => {
        const res = await app.request(API_PATHS.DOMAINS, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: ownerCookie },
          body: JSON.stringify({ name }),
        });
        expect(res.status).toBe(200);
        return ((await res.json()) as { domain: { id: string } }).domain.id;
      };
      const domA = await createDom("DomainA");
      const domB = await createDom("DomainB");
      const domC = await createDom("DomainC");

      await app.request(`/api/domains/${domA}/stewards`, {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ steward_user_ids: [carolId] }),
      });
      await app.request(`/api/domains/${domC}/stewards`, {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ steward_user_ids: [daveId] }),
      });

      // 4. Seed source doc owned by bob & test ADR-094 pending isolation
      fs.writeFileSync(
        path.join(vault.realDir, "bob-note.md"),
        "# Bob Note\n\nBob writes about [[ZeroTrust]] architecture in detail.\n",
      );
      await services.documents.runSyncedScan("manual_calibrate");
      const treeRes = await app.request(API_PATHS.DOCUMENTS_TREE, {
        headers: { cookie: ownerCookie },
      });
      const treeJson = (await treeRes.json()) as {
        items: Array<{ id: string; relative_path: string; content_hash: string }>;
      };
      const bobDoc = treeJson.items.find((d) => d.relative_path === "bob-note.md")!;
      const bobDocId = bobDoc.id;
      const bobDocHash = services.store.getDocumentById(bobDocId)!.document.content_hash;
      expect(bobDocId).toBeTruthy();

      await app.request(API_PATHS.DOCUMENT_AUTHOR.replace(":id", encodeURIComponent(bobDocId!)), {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ author_user_id: bobId }),
      });

      // Stash pending concept by bob
      const sampleEvidence = {
        document_id: bobDocId,
        relative_path: bobDoc.relative_path,
        content_hash: bobDocHash,
        locator: "L3",
        excerpt: "Bob writes about [[ZeroTrust]] architecture in detail.",
      };
      const stashRes = await app.request(API_PATHS.CONCEPTS_PENDING, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({
          name: "ZeroTrustStash",
          evidence: sampleEvidence,
        }),
      });
      expect(stashRes.status).toBe(200);

      // ADR-094: Carol (Steward) cannot see or confirm/reject Bob's pending candidate
      const carolTriage = services.triageQueue.listMyPendingCandidates({
        kind: "user",
        account_id: "acc-carol",
        user_id: carolId,
        system_role: "contributor",
        steward_domain_ids: [domA],
      });
      expect(carolTriage.some((p) => p.name === "ZeroTrustStash")).toBe(false);

      const carolConfirmRes = await app.request(API_PATHS.CONCEPTS_CONFIRM, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: carolCookie },
        body: JSON.stringify({
          pending_key: "zerotruststash",
          name: "ZeroTrustStash",
          summary: "Zero Trust security model for distributed services.",
          key_points: ["Never trust, always verify"],
          domain_ids: [domA],
          evidence: [sampleEvidence],
        }),
      });
      expect(carolConfirmRes.status).toBe(403);

      // 5. Owner creates multi-domain concept in [domA, domB]
      const createRes = await app.request(API_PATHS.CONCEPTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          name: "ZeroTrustCore",
          summary: "Initial zero trust definition.",
          key_points: ["Verify explicitly"],
          domain_ids: [domA, domB],
          aliases: ["ZTC"],
          tags: ["security"],
          properties: { tier: "core" },
          evidence: [sampleEvidence],
        }),
      });
      expect(createRes.status).toBe(200);
      const created = (await createRes.json()) as {
        concept: { id: string };
        file_sha256: string;
      };
      const conceptId = created.concept.id;
      const sha0 = created.file_sha256;

      // Record baseline cursor before governance actions
      const cursorBeforeRes = await app.request(`${API_PATHS.SYSTEM_CHANGES_SINCE}?cursor=0`, {
        headers: { cookie: bobCookie },
      });
      expect(cursorBeforeRes.status).toBe(200);
      const cursorBefore = ((await cursorBeforeRes.json()) as { latest_cursor: number })
        .latest_cursor;

      // 6. Contributor (Bob) POST /api/concepts -> 202 ProposalQueuedResponse
      const bobCreateRes = await app.request(API_PATHS.CONCEPTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({
          name: "ContributorConcept",
          summary: "Proposed by contributor.",
          key_points: ["Point 1"],
          domain_ids: [domA],
        }),
      });
      expect(bobCreateRes.status).toBe(202);
      const bobCreateQueued = (await bobCreateRes.json()) as {
        queued: true;
        proposal: { proposal_id: string };
      };
      expect(bobCreateQueued.queued).toBe(true);

      // Withdraw by non-submitter (Carol) -> 403; withdraw by submitter (Bob) -> 200
      const carolWithdrawRes = await app.request(
        API_PATHS.GOVERNANCE_PROPOSAL_WITHDRAW.replace(":id", bobCreateQueued.proposal.proposal_id),
        { method: "POST", headers: { cookie: carolCookie } },
      );
      expect(carolWithdrawRes.status).toBe(403);

      const bobWithdrawRes = await app.request(
        API_PATHS.GOVERNANCE_PROPOSAL_WITHDRAW.replace(":id", bobCreateQueued.proposal.proposal_id),
        { method: "POST", headers: { cookie: bobCookie } },
      );
      expect(bobWithdrawRes.status).toBe(200);

      // 7. L1 3-Way Auto-Merge: Owner appends alias (sha0 -> sha1), Bob appends tag using stale sha0 -> 200 merged!
      const ownerPatchRes = await app.request(apiPathHelpers.conceptById(conceptId), {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          name: "ZeroTrustCore",
          summary: "Initial zero trust definition.",
          key_points: ["Verify explicitly"],
          aliases: ["ZTC", "ZeroTrustAlias"],
          tags: ["security"],
          properties: { tier: "core" },
          expected_file_sha256: sha0,
        }),
      });
      expect(ownerPatchRes.status).toBe(200);
      const sha1 = ((await ownerPatchRes.json()) as { file_sha256: string }).file_sha256;

      const bobL1MergeRes = await app.request(apiPathHelpers.conceptById(conceptId), {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({
          name: "ZeroTrustCore",
          summary: "Initial zero trust definition.",
          key_points: ["Verify explicitly"],
          aliases: ["ZTC"],
          tags: ["security", "network"],
          properties: { tier: "core" },
          expected_file_sha256: sha0,
        }),
      });
      expect(bobL1MergeRes.status).toBe(200);
      const bobMerged = (await bobL1MergeRes.json()) as {
        concept: { aliases: string[]; tags: string[] };
        file_sha256: string;
      };
      expect(bobMerged.concept.aliases).toContain("ZeroTrustAlias");
      expect(bobMerged.concept.tags).toContain("network");
      const sha2 = bobMerged.file_sha256;

      // 8. 409 MERGE_CONFLICT + 1-click convert to proposal
      // Carol (Steward of domA) updates property tier -> "strict" (sha2 -> sha3)
      const carolPropRes = await app.request(apiPathHelpers.conceptById(conceptId), {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: carolCookie },
        body: JSON.stringify({
          name: "ZeroTrustCore",
          summary: "Initial zero trust definition.",
          key_points: ["Verify explicitly"],
          aliases: bobMerged.concept.aliases,
          tags: bobMerged.concept.tags,
          properties: { tier: "strict" },
          expected_file_sha256: sha2,
        }),
      });
      expect(carolPropRes.status).toBe(200);
      const sha3 = ((await carolPropRes.json()) as { file_sha256: string }).file_sha256;

      // Owner also updates property tier -> "edge" using stale sha2 -> 409 MERGE_CONFLICT
      const conflictRes = await app.request(apiPathHelpers.conceptById(conceptId), {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          name: "ZeroTrustCore",
          summary: "Initial zero trust definition.",
          key_points: ["Verify explicitly"],
          aliases: bobMerged.concept.aliases,
          tags: bobMerged.concept.tags,
          properties: { tier: "edge" },
          expected_file_sha256: sha2,
        }),
      });
      expect(conflictRes.status).toBe(409);
      const conflictBody = (await conflictRes.json()) as { error: { code: string } };
      expect(conflictBody.error.code).toBe("MERGE_CONFLICT");

      // Convert conflict to proposal -> POST /api/governance/proposals
      const convertRes = await app.request(API_PATHS.GOVERNANCE_PROPOSALS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({
          target_kind: "concept",
          target_id: conceptId,
          action_id: "concept.update_l1",
          base_file_sha256: sha2,
          patch_payload: { properties: { tier: "edge" } },
          conflict_fields: ["properties.tier"],
        }),
      });
      expect(convertRes.status).toBe(200);
      const conflictProposalId = (
        (await convertRes.json()) as { proposal: { proposal_id: string } }
      ).proposal.proposal_id;

      // Approving conflict proposal whose base sha2 conflicts with current sha3 -> 409 PROPOSAL_SUPERSEDED!
      const approveSupersededRes = await app.request(
        API_PATHS.GOVERNANCE_PROPOSAL_APPROVE.replace(":id", conflictProposalId),
        {
          method: "POST",
          headers: { "content-type": "application/json", cookie: carolCookie },
          body: JSON.stringify({ comment: "try approve" }),
        },
      );
      expect(approveSupersededRes.status).toBe(409);
      const supersededBody = (await approveSupersededRes.json()) as { error: { code: string } };
      expect(supersededBody.error.code).toBe("PROPOSAL_SUPERSEDED");

      // 9. Contributor L3 update -> 202 + Multi-domain Steward single-signoff & Non-steward 403
      const bobL3Res = await app.request(apiPathHelpers.conceptById(conceptId), {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({
          name: "ZeroTrustCore",
          summary: "Updated summary by Bob via L3 proposal.",
          key_points: ["Verify explicitly", "Least privilege"],
          aliases: bobMerged.concept.aliases,
          tags: bobMerged.concept.tags,
          properties: { tier: "strict" },
          expected_file_sha256: sha3,
        }),
      });
      expect(bobL3Res.status).toBe(202);
      const l3ProposalId = ((await bobL3Res.json()) as { proposal: { proposal_id: string } })
        .proposal.proposal_id;

      // Dave (Steward of domC, NOT domA/domB) tries to approve -> 403 ROLE_FORBIDDEN
      const daveApproveRes = await app.request(
        API_PATHS.GOVERNANCE_PROPOSAL_APPROVE.replace(":id", l3ProposalId),
        { method: "POST", headers: { cookie: daveCookie } },
      );
      expect(daveApproveRes.status).toBe(403);

      // Carol (Steward of domA) approves -> single-signoff succeeds 200!
      const carolApproveRes = await app.request(
        API_PATHS.GOVERNANCE_PROPOSAL_APPROVE.replace(":id", l3ProposalId),
        {
          method: "POST",
          headers: { "content-type": "application/json", cookie: carolCookie },
          body: JSON.stringify({ comment: "LGTM" }),
        },
      );
      expect(carolApproveRes.status).toBe(200);
      const approvedBody = (await carolApproveRes.json()) as {
        proposal: { status: string };
        applied_concept?: { summary: string };
      };
      expect(approvedBody.proposal.status).toBe("approved");
      expect(approvedBody.applied_concept?.summary).toBe("Updated summary by Bob via L3 proposal.");

      // 10. Steward queue & mine counts
      const mineRes = await app.request(`${API_PATHS.GOVERNANCE_PROPOSALS}?scope=mine`, {
        headers: { cookie: bobCookie },
      });
      expect(mineRes.status).toBe(200);
      const mineJson = (await mineRes.json()) as { items: Array<{ proposal_id: string }> };
      expect(mineJson.items.some((p) => p.proposal_id === l3ProposalId)).toBe(true);

      // 11. Relation create by Contributor -> 202
      const secondRes = await app.request(API_PATHS.CONCEPTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          name: "MicroSegmentation",
          summary: "Network segmentation control.",
          key_points: ["Isolate workloads"],
          domain_ids: [DEFAULT_DOMAIN_ID],
        }),
      });
      const secondId = ((await secondRes.json()) as { concept: { id: string } }).concept.id;

      const bobRelRes = await app.request(API_PATHS.RELATIONS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({
          source_id: conceptId,
          target_id: secondId,
          relation_type: "DEPENDS_ON",
          rationale: "Zero trust requires micro-segmentation.",
        }),
      });
      expect(bobRelRes.status).toBe(202);

      // 12. AI incremental_authorized by Contributor -> 403 ROLE_FORBIDDEN
      const bobAiRes = await app.request(API_PATHS.AI_DISCOVERY_RUN, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({ scope: "incremental_authorized" }),
      });
      expect(bobAiRes.status).toBe(403);

      // 13. Changes-since incremental cursor increased
      const cursorAfterRes = await app.request(
        `${API_PATHS.SYSTEM_CHANGES_SINCE}?cursor=${cursorBefore}`,
        { headers: { cookie: bobCookie } },
      );
      expect(cursorAfterRes.status).toBe(200);
      const cursorAfter = (await cursorAfterRes.json()) as {
        cursor: number;
        latest_cursor: number;
        changes: Array<{ id: number; family: string }>;
      };
      expect(cursorAfter.latest_cursor).toBeGreaterThan(cursorBefore);
      expect(cursorAfter.changes.some((ch) => ch.family === "governance")).toBe(true);

      // 14. Activity stream & hash audit chain integrity
      const activityRes = await app.request(
        API_PATHS.CONCEPT_ACTIVITY.replace(":id", encodeURIComponent(conceptId)),
        { headers: { cookie: bobCookie } },
      );
      expect(activityRes.status).toBe(200);
      const { events } = (await activityRes.json()) as {
        events: Array<{ event_type: string }>;
      };
      expect(events.some((e) => e.event_type === "concept.merged")).toBe(true);
      expect(events.some((e) => e.event_type === "proposal.created")).toBe(true);
      expect(events.some((e) => e.event_type === "proposal.approved")).toBe(true);
      expect(events.some((e) => e.event_type === "proposal.superseded")).toBe(true);

      const chainVerify = services.auditChain.verifyChain();
      expect(chainVerify.valid).toBe(true);
      expect(chainVerify.total_entries).toBeGreaterThan(0);

      // 15. Library scan (Owner/Steward only) & rebuild-index (Owner only) RBAC
      const bobScanRes = await app.request(API_PATHS.LIBRARY_SCAN, {
        method: "POST",
        headers: { cookie: bobCookie },
      });
      expect(bobScanRes.status).toBe(403);
      const carolScanRes = await app.request(API_PATHS.LIBRARY_SCAN, {
        method: "POST",
        headers: { cookie: carolCookie },
      });
      expect(carolScanRes.status).toBe(200);

      const bobRebuildRes = await app.request(API_PATHS.LIBRARY_REBUILD_INDEX, {
        method: "POST",
        headers: { cookie: bobCookie },
      });
      expect(bobRebuildRes.status).toBe(403);
      const carolRebuildRes = await app.request(API_PATHS.LIBRARY_REBUILD_INDEX, {
        method: "POST",
        headers: { cookie: carolCookie },
      });
      expect(carolRebuildRes.status).toBe(403);
      const ownerRebuildRes = await app.request(API_PATHS.LIBRARY_REBUILD_INDEX, {
        method: "POST",
        headers: { cookie: ownerCookie },
      });
      expect(ownerRebuildRes.status).toBe(200);

      // 16. AI pending relation: author self-manages L1 directly, other users (even Steward) get 403
      services.store.insertPendingRelation({
        pending_rel_id: "pending-rel-bob-1",
        run_id: "run-bob-1",
        source_ref_kind: "pending",
        source_ref: "zerotruststash",
        source_name: "ZeroTrustStash",
        target_ref_kind: "concept",
        target_ref: conceptId,
        target_name: "ZeroTrustCore",
        relation_type: "depends_on",
        rationale: "Bob 文档中的候选关系",
        evidence: [sampleEvidence],
        created_at: new Date().toISOString(),
      });
      const carolRejectPendingRelRes = await app.request(
        API_PATHS.RELATION_PENDING_REJECT.replace(":id", "pending-rel-bob-1"),
        { method: "POST", headers: { cookie: carolCookie } },
      );
      expect(carolRejectPendingRelRes.status).toBe(403);

      const bobRejectPendingRelRes = await app.request(
        API_PATHS.RELATION_PENDING_REJECT.replace(":id", "pending-rel-bob-1"),
        { method: "POST", headers: { cookie: bobCookie } },
      );
      expect(bobRejectPendingRelRes.status).toBe(200);
    } finally {
      services.collab.close();
    }
  });
});
