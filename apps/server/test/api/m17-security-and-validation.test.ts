import { API_PATHS, DEFAULT_DOMAIN_ID } from "@cheeses/shared";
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

describe("v2.0 M17 Security & Validation Sweep", () => {
  it("prevents concurrent double-approve, enforces L3 on tag/alias/domain removal, live steward check, evidence ownership, and input bounds", async () => {
    const vault = createTempVault();
    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "required",
      bootstrapToken: "sweep-boot-token",
    });
    await services.system.initializeOnBoot();

    try {
      // 1. Bootstrap Owner (alice)
      const bootRes = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          bootstrap_token: "sweep-boot-token",
          username: "alice",
          password: "Password123!",
          name: "Alice",
        }),
      });
      expect(bootRes.status).toBe(200);
      const aliceCookie = extractCookie(bootRes);

      // Create org users + accounts: bob (contributor) and carol (steward candidate)
      await app.request(API_PATHS.ORG_SYNC, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: aliceCookie },
        body: JSON.stringify({
          format: "json",
          payload: {
            users: [
              { external_ref: "bob-ref", name: "Bob", department: "Eng" },
              { external_ref: "carol-ref", name: "Carol", department: "Eng" },
            ],
          },
        }),
      });
      const orgUsers = (await (
        await app.request(API_PATHS.ORG_USERS, { headers: { cookie: aliceCookie } })
      ).json()) as { users: Array<{ user_id: string; name: string }> };
      const bobId = orgUsers.users.find((u) => u.name === "Bob")!.user_id;
      const carolId = orgUsers.users.find((u) => u.name === "Carol")!.user_id;

      await app.request(API_PATHS.ORG_ACCOUNTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: aliceCookie },
        body: JSON.stringify({
          username: "bob",
          password: "Password123!",
          user_id: bobId,
          system_role: "contributor",
        }),
      });
      await app.request(API_PATHS.ORG_ACCOUNTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: aliceCookie },
        body: JSON.stringify({
          username: "carol",
          password: "Password123!",
          user_id: carolId,
          system_role: "contributor",
        }),
      });
      const bobCookie = await login(app, "bob", "Password123!");
      const carolCookie = await login(app, "carol", "Password123!");

      // Create domain "DomainA" and assign Carol as steward
      const domRes = await app.request(API_PATHS.DOMAINS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: aliceCookie },
        body: JSON.stringify({ name: "DomainA", description: "Test domain", color: "sky" }),
      });
      expect(domRes.status).toBe(200);
      const domainAId = ((await domRes.json()) as { domain: { id: string } }).domain.id;

      // Register Alice's private document
      const aliceUserId = orgUsers.users.find((u) => u.name === "Alice")?.user_id;
      const nowIso = new Date().toISOString();
      const aliceDoc = await services.command.upsertSourceDocument(
        {
          id: "11111111-1111-4111-8111-111111111111",
          relative_path: "alice-secret.md",
          title: "Alice Secret",
          acknowledged_hash: "a".repeat(64),
          ingested_at: nowIso,
          acknowledged_at: nowIso,
          author_user_id: aliceUserId,
        },
        {
          content_hash: "a".repeat(64),
          status: "synced",
          content_markdown: "# Alice Secret",
        },
      );

      // Sweep #5: Bob cannot forge Alice's private document into evidence
      const forgedCreateRes = await app.request(API_PATHS.CONCEPTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({
          name: "ForgedEvidenceConcept",
          summary: "Summary",
          key_points: ["KP1"],
          domain_ids: [domainAId],
          evidence: [
            {
              document_id: aliceDoc.id,
              relative_path: "fake/path.md",
              locator: "L1",
              excerpt: "stolen",
              content_hash: "a".repeat(64),
            },
          ],
        }),
      });
      expect(forgedCreateRes.status).toBe(403);

      // Sweep #11: Invalid concept names, >30 tags, non-existent domain_ids -> 422
      for (const badName of ["..", ".", "a/b", "a\\b", "x".repeat(81)]) {
        const res = await app.request(API_PATHS.CONCEPTS, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: aliceCookie },
          body: JSON.stringify({ name: badName, summary: "Summary", key_points: [] }),
        });
        expect(res.status).toBe(422);
      }

      const tooManyTagsRes = await app.request(API_PATHS.CONCEPTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: aliceCookie },
        body: JSON.stringify({
          name: "ValidName",
          summary: "Summary",
          key_points: [],
          tags: Array.from({ length: 31 }, (_, i) => `t${i}`),
        }),
      });
      expect(tooManyTagsRes.status).toBe(422);

      const badDomainRes = await app.request(API_PATHS.CONCEPTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: aliceCookie },
        body: JSON.stringify({
          name: "ValidName",
          summary: "Summary",
          key_points: [],
          domain_ids: ["non-existent-domain"],
        }),
      });
      expect(badDomainRes.status).toBe(422);

      // Sweep #6: Malformed patch_payload in POST /api/governance/proposals -> 422
      const badProposalRes = await app.request(API_PATHS.GOVERNANCE_PROPOSALS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({
          target_kind: "concept",
          target_id: "new-id",
          action_id: "concept.create",
          patch_payload: { bad_field: 123 },
        }),
      });
      expect(badProposalRes.status).toBe(422);

      // Sweep #1 & #4: Bob creates concept.create proposal in DomainA
      const createPropRes = await app.request(API_PATHS.GOVERNANCE_PROPOSALS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({
          target_kind: "concept",
          target_id: "ConcurrentConcept",
          action_id: "concept.create",
          patch_payload: {
            name: "ConcurrentConcept",
            summary: "Concurrent summary",
            key_points: ["KP1"],
            domain_ids: [domainAId],
          },
        }),
      });
      expect(createPropRes.status).toBe(200);
      const propId = ((await createPropRes.json()) as { proposal: { proposal_id: string } })
        .proposal.proposal_id;

      // Newly assign Carol as steward AFTER proposal creation -> Carol sees it in steward_queue (Sweep #4)
      await app.request(API_PATHS.DOMAIN_STEWARDS.replace(":id", domainAId), {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: aliceCookie },
        body: JSON.stringify({ steward_user_ids: [carolId] }),
      });

      const carolQueue = (await (
        await app.request(`${API_PATHS.GOVERNANCE_PROPOSALS}?scope=steward_queue`, {
          headers: { cookie: carolCookie },
        })
      ).json()) as { items: Array<{ proposal_id: string }> };
      expect(carolQueue.items.some((p) => p.proposal_id === propId)).toBe(true);

      // Concurrent double-approve by Alice and Carol -> exactly one 200 and one 409, and 1 concept created (Sweep #1)
      const [approveA, approveC] = await Promise.all([
        app.request(API_PATHS.GOVERNANCE_PROPOSAL_APPROVE.replace(":id", propId), {
          method: "POST",
          headers: { "content-type": "application/json", cookie: aliceCookie },
          body: JSON.stringify({ comment: "a" }),
        }),
        app.request(API_PATHS.GOVERNANCE_PROPOSAL_APPROVE.replace(":id", propId), {
          method: "POST",
          headers: { "content-type": "application/json", cookie: carolCookie },
          body: JSON.stringify({ comment: "c" }),
        }),
      ]);
      const statuses = [approveA.status, approveC.status].sort();
      expect(statuses).toEqual([200, 409]);

      const conceptsList = (await (
        await app.request(`${API_PATHS.CONCEPTS}?status=certified`, {
          headers: { cookie: aliceCookie },
        })
      ).json()) as { items: Array<{ id: string; name: string }> };
      const createdMatches = conceptsList.items.filter((c) => c.name === "ConcurrentConcept");
      expect(createdMatches.length).toBe(1);
      const conceptId = createdMatches[0]!.id;

      // Sweep #2 & #12: Bob appends tags/aliases/domain_ids -> L1 (200); Bob removes tag -> L3 (202)
      const detail1 = (await (
        await app.request(API_PATHS.CONCEPT_BY_ID.replace(":id", conceptId), {
          headers: { cookie: bobCookie },
        })
      ).json()) as {
        file_sha256: string;
        concept: { name: string; summary: string; key_points: string[] };
      };

      const appendRes = await app.request(API_PATHS.CONCEPT_BY_ID.replace(":id", conceptId), {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({
          name: detail1.concept.name,
          summary: detail1.concept.summary,
          key_points: detail1.concept.key_points,
          tags: ["tag1"],
          aliases: ["alias1"],
          domain_ids: [domainAId, DEFAULT_DOMAIN_ID],
          expected_file_sha256: detail1.file_sha256,
        }),
      });
      expect(appendRes.status).toBe(200);
      const appendBody = (await appendRes.json()) as { file_sha256: string };

      // Removing tag1 -> 202 proposal
      const removeTagRes = await app.request(API_PATHS.CONCEPT_BY_ID.replace(":id", conceptId), {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({
          name: detail1.concept.name,
          summary: detail1.concept.summary,
          key_points: detail1.concept.key_points,
          tags: [],
          expected_file_sha256: appendBody.file_sha256,
        }),
      });
      expect(removeTagRes.status).toBe(202);
      const removeTagPropId = ((await removeTagRes.json()) as { proposal: { proposal_id: string } })
        .proposal.proposal_id;

      // Sweep #4: Revoke Carol as steward -> Carol can no longer approve removeTagPropId (403)
      await app.request(API_PATHS.DOMAIN_STEWARDS.replace(":id", domainAId), {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: aliceCookie },
        body: JSON.stringify({ steward_user_ids: [] }),
      });
      const revokedApproveRes = await app.request(
        API_PATHS.GOVERNANCE_PROPOSAL_APPROVE.replace(":id", removeTagPropId),
        {
          method: "POST",
          headers: { "content-type": "application/json", cookie: carolCookie },
          body: JSON.stringify({ comment: "revoked" }),
        },
      );
      expect(revokedApproveRes.status).toBe(403);

      // N1: Legacy concept with "/" in name can still be edited without renaming
      const legacyId = "22222222-2222-4222-8222-222222222222";
      const fsMod = await import("node:fs");
      const pathMod = await import("node:path");
      fsMod.writeFileSync(
        pathMod.join(vault.realDir, "concepts", "io-legacy.md"),
        `---\nspec_version: "1.0"\nid: "${legacyId}"\ndomain_ids:\n  - "${DEFAULT_DOMAIN_ID}"\nname: "输入/输出"\naliases: []\nsummary: "Legacy IO"\ntags: []\ncertification: certified\nontology_version: 1\nproperties: {}\nevidence: []\nlifecycle: active\n---\n\n# 输入/输出\n\n## 核心要点\n\n## 说明与思考\n`,
        "utf8",
      );
      const cursorBeforeScan = (
        (await (
          await app.request(`${API_PATHS.SYSTEM_CHANGES_SINCE}?cursor=0`, {
            headers: { cookie: aliceCookie },
          })
        ).json()) as { latest_cursor: number }
      ).latest_cursor;
      const scanRes = await app.request(API_PATHS.LIBRARY_SCAN, {
        method: "POST",
        headers: { cookie: aliceCookie },
      });
      expect(scanRes.status).toBe(200);
      const cursorAfterScan = (
        (await (
          await app.request(`${API_PATHS.SYSTEM_CHANGES_SINCE}?cursor=0`, {
            headers: { cookie: aliceCookie },
          })
        ).json()) as { latest_cursor: number }
      ).latest_cursor;
      expect(cursorAfterScan).toBeGreaterThan(cursorBeforeScan);

      const legacyDetail = (await (
        await app.request(API_PATHS.CONCEPT_BY_ID.replace(":id", legacyId), {
          headers: { cookie: aliceCookie },
        })
      ).json()) as { file_sha256: string };
      const legacyPatchRes = await app.request(API_PATHS.CONCEPT_BY_ID.replace(":id", legacyId), {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: aliceCookie },
        body: JSON.stringify({
          name: "输入/输出",
          summary: "Legacy IO",
          key_points: [],
          tags: ["io"],
          expected_file_sha256: legacyDetail.file_sha256,
        }),
      });
      expect(legacyPatchRes.status).toBe(200);

      // Item 5: Forged excerpt on own document -> 422
      const forgedExcerptRes = await app.request(API_PATHS.CONCEPTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: aliceCookie },
        body: JSON.stringify({
          name: "ExcerptCheckConcept",
          summary: "Summary",
          key_points: [],
          evidence: [
            {
              document_id: aliceDoc.id,
              relative_path: "alice-secret.md",
              locator: "L1",
              excerpt: "fabricated text not in document",
              content_hash: "a".repeat(64),
            },
          ],
        }),
      });
      expect(forgedExcerptRes.status).toBe(422);
    } finally {
      vault.cleanup();
    }
  });
});
