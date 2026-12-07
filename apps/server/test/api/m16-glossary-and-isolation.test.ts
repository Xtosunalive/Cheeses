import fs from "node:fs";
import path from "node:path";
import { API_PATHS, DEFAULT_DOMAIN_ID, apiPathHelpers } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { canActorSeeAuthor } from "../../src/core/member-source-dirs.js";

function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) {
    throw new Error("Missing set-cookie header");
  }
  return setCookie.split(";")[0]!;
}

async function loginAs(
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
  return extractSessionCookie(res);
}

describe("v2.0 M16: Author Isolation (ADR-094) & Glossary Endpoints (ADR-090)", () => {
  it("enforces author isolation, member_source_dirs lock, pending isolation, evidence masking, and glossary endpoints", async () => {
    const vault = createTempVault();
    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "required",
      bootstrapToken: "m16-bootstrap-token",
    });
    await services.system.initializeOnBoot();

    try {
      // 1. Bootstrap Owner (alice)
      const bootRes = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          bootstrap_token: "m16-bootstrap-token",
          username: "alice",
          password: "Password123!",
          name: "Alice Owner",
        }),
      });
      expect(bootRes.status).toBe(200);
      const ownerCookie = extractSessionCookie(bootRes);

      // 2. Sync org users (bob, carol) & create accounts
      const syncOrgRes = await app.request(API_PATHS.ORG_SYNC, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          format: "json",
          payload: {
            users: [
              {
                external_ref: "ext-bob",
                name: "Bob Contributor",
                department: "Engineering",
                role_title: "Engineer",
                email: "bob@example.com",
              },
              {
                external_ref: "ext-carol",
                name: "Carol Contributor",
                department: "Engineering",
                role_title: "Engineer",
                email: "carol@example.com",
              },
            ],
          },
        }),
      });
      expect(syncOrgRes.status).toBe(200);

      const orgUsersRes = await app.request(API_PATHS.ORG_USERS, {
        headers: { cookie: ownerCookie },
      });
      expect(orgUsersRes.status).toBe(200);
      const orgUsersJson = (await orgUsersRes.json()) as {
        users: Array<{ user_id: string; name: string }>;
      };
      const ownerUserId = services.collab.getPrimaryOwnerUserId()!;
      const bobUserId = orgUsersJson.users.find((u) => u.name === "Bob Contributor")!.user_id;
      const carolUserId = orgUsersJson.users.find((u) => u.name === "Carol Contributor")!.user_id;

      const createBobRes = await app.request(API_PATHS.ORG_ACCOUNTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          user_id: bobUserId,
          username: "bob",
          password: "Password123!",
          system_role: "contributor",
        }),
      });
      expect(createBobRes.status).toBe(200);

      const createCarolRes = await app.request(API_PATHS.ORG_ACCOUNTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          user_id: carolUserId,
          username: "carol",
          password: "Password123!",
          system_role: "contributor",
        }),
      });
      expect(createCarolRes.status).toBe(200);

      const bobCookie = await loginAs(app, "bob", "Password123!");
      const carolCookie = await loginAs(app, "carol", "Password123!");

      // 3. Configure member_source_dirs in ontology.yaml and create source docs
      await services.command.runExclusive(async () => {
        const current = services.store.getOntology();
        await services.command.persistOntologyUnlocked({
          ...current,
          member_source_dirs: [
            { path_prefix: "bob-notes/", user_id: bobUserId },
            { path_prefix: "carol-notes/", user_id: carolUserId },
          ],
        });
      });

      fs.mkdirSync(path.join(vault.realDir, "bob-notes"), { recursive: true });
      fs.mkdirSync(path.join(vault.realDir, "carol-notes"), { recursive: true });
      fs.mkdirSync(path.join(vault.realDir, "shared"), { recursive: true });

      fs.writeFileSync(
        path.join(vault.realDir, "bob-notes", "bob-doc.md"),
        "# Bob Private Note\n\nThis note contains bobSecretToken42 and [[BobTerm]].\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(vault.realDir, "carol-notes", "carol-doc.md"),
        "# Carol Private Note\n\nThis note contains carolSecretToken99 and [[CarolTerm]].\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(vault.realDir, "shared", "public-note.md"),
        "# Shared Public Note\n\nUnowned legacy note.\n",
        "utf8",
      );

      await services.documents.runSyncedScan("manual_calibrate");

      const bobDoc = services.store.getDocumentByRelPath("bob-notes/bob-doc.md")!.document;
      const carolDoc = services.store.getDocumentByRelPath("carol-notes/carol-doc.md")!.document;
      const sharedDoc = services.store.getDocumentByRelPath("shared/public-note.md")!.document;

      expect(bobDoc.author_user_id).toBe(bobUserId);
      expect(bobDoc.author_locked).toBe(true);
      expect(carolDoc.author_user_id).toBe(carolUserId);
      expect(carolDoc.author_locked).toBe(true);
      expect(sharedDoc.author_user_id).toBe(ownerUserId);
      expect(sharedDoc.author_locked).toBe(false);

      // 4. Author isolation in GET /api/documents/tree
      const bobTreeRes = await app.request(API_PATHS.DOCUMENTS_TREE, {
        headers: { cookie: bobCookie },
      });
      expect(bobTreeRes.status).toBe(200);
      const bobTree = (await bobTreeRes.json()) as {
        total: number;
        items: Array<{ id: string }>;
      };
      expect(bobTree.total).toBe(1);
      expect(bobTree.items.map((i) => i.id)).toEqual([bobDoc.id]);

      const ownerTreeRes = await app.request(API_PATHS.DOCUMENTS_TREE, {
        headers: { cookie: ownerCookie },
      });
      expect(ownerTreeRes.status).toBe(200);
      const ownerTree = (await ownerTreeRes.json()) as { total: number };
      expect(ownerTree.total).toBe(3);

      // 5. Direct document access: 404 for other user's doc; Owner reads private -> audit logged
      const bobReadsCarol = await app.request(apiPathHelpers.documentById(carolDoc.id), {
        headers: { cookie: bobCookie },
      });
      expect(bobReadsCarol.status).toBe(404);

      const ownerReadsCarol = await app.request(apiPathHelpers.documentById(carolDoc.id), {
        headers: { cookie: ownerCookie },
      });
      expect(ownerReadsCarol.status).toBe(200);

      const auditRows = services.collab.db
        .prepare(
          "SELECT actor_user_id, action_id, target_ref, detail_summary FROM hash_audit_entries WHERE action_id = 'document.owner_read_private'",
        )
        .all() as Array<{
        actor_user_id: string;
        action_id: string;
        target_ref: string;
        detail_summary: string;
      }>;
      expect(auditRows.length).toBe(1);
      expect(auditRows[0]!.target_ref).toBe(carolDoc.id);
      expect(auditRows[0]!.detail_summary).not.toContain("carolSecretToken99");

      const chainVerifyRes = await app.request(API_PATHS.AUDIT_CHAIN_VERIFY, {
        headers: { cookie: ownerCookie },
      });
      expect(chainVerifyRes.status).toBe(200);
      const chainVerify = (await chainVerifyRes.json()) as { valid: boolean };
      expect(chainVerify.valid).toBe(true);

      // 6. Search isolation (GET /api/search)
      const bobSearchCarol = await app.request(`${API_PATHS.SEARCH}?q=carolSecretToken99`, {
        headers: { cookie: bobCookie },
      });
      expect(bobSearchCarol.status).toBe(200);
      const bobSearchCarolJson = (await bobSearchCarol.json()) as { documents: unknown[] };
      expect(bobSearchCarolJson.documents).toHaveLength(0);

      const bobSearchOwn = await app.request(`${API_PATHS.SEARCH}?q=bobSecretToken42`, {
        headers: { cookie: bobCookie },
      });
      expect(bobSearchOwn.status).toBe(200);
      const bobSearchOwnJson = (await bobSearchOwn.json()) as { documents: Array<{ id: string }> };
      expect(bobSearchOwnJson.documents.map((d) => d.id)).toEqual([bobDoc.id]);

      // 7. PATCH /api/documents/:id/author
      const lockedPatchRes = await app.request(apiPathHelpers.documentAuthor(bobDoc.id), {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ author_user_id: carolUserId }),
      });
      expect(lockedPatchRes.status).toBe(409);
      const lockedBody = (await lockedPatchRes.json()) as { error: { code: string } };
      expect(lockedBody.error.code).toBe("AUTHOR_LOCKED_BY_MEMBER_DIR");

      // Owner unassigns shared doc, then Bob claims unowned shared doc
      const unassignRes = await app.request(apiPathHelpers.documentAuthor(sharedDoc.id), {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ author_user_id: null }),
      });
      expect(unassignRes.status).toBe(200);
      const claimRes = await app.request(apiPathHelpers.documentAuthor(sharedDoc.id), {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({ author_user_id: bobUserId }),
      });
      expect(claimRes.status).toBe(200);
      const claimedJson = (await claimRes.json()) as {
        document: { author_user_id: string | null };
      };
      expect(claimedJson.document.author_user_id).toBe(bobUserId);

      // Carol cannot steal Bob's claimed doc
      const stealRes = await app.request(apiPathHelpers.documentAuthor(sharedDoc.id), {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: carolCookie },
        body: JSON.stringify({ author_user_id: carolUserId }),
      });
      expect(stealRes.status).toBe(403);

      // Owner reassigns shared doc to Carol
      const assignRes = await app.request(apiPathHelpers.documentAuthor(sharedDoc.id), {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ author_user_id: carolUserId }),
      });
      expect(assignRes.status).toBe(200);

      // 8. Pending candidate isolation (stash as Bob & Carol)
      const stashBobRes = await app.request(API_PATHS.CONCEPTS_PENDING, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({
          name: "BobTerm",
          evidence: {
            document_id: bobDoc.id,
            relative_path: bobDoc.relative_path,
            content_hash: bobDoc.content_hash,
            locator: "L3",
            excerpt: "This note contains bobSecretToken42 and [[BobTerm]].",
          },
        }),
      });
      expect(stashBobRes.status).toBe(200);

      const stashCarolRes = await app.request(API_PATHS.CONCEPTS_PENDING, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: carolCookie },
        body: JSON.stringify({
          name: "CarolTerm",
          evidence: {
            document_id: carolDoc.id,
            relative_path: carolDoc.relative_path,
            content_hash: carolDoc.content_hash,
            locator: "L3",
            excerpt: "This note contains carolSecretToken99 and [[CarolTerm]].",
          },
        }),
      });
      expect(stashCarolRes.status).toBe(200);

      const bobPendingListRes = await app.request(`${API_PATHS.CONCEPTS}?status=pending`, {
        headers: { cookie: bobCookie },
      });
      expect(bobPendingListRes.status).toBe(200);
      const bobPendingList = (await bobPendingListRes.json()) as {
        items: Array<{ pending_key?: string; name: string }>;
      };
      expect(bobPendingList.items.map((i) => i.name)).toEqual(["BobTerm"]);

      const carolPending = services.store
        .listPendingConcepts()
        .find((p) => p.name === "CarolTerm")!;
      expect(carolPending).toBeDefined();
      expect(carolPending.owner_user_id).toBe(carolUserId);

      const bobGetCarolPending = await app.request(
        apiPathHelpers.conceptPendingByKey(carolPending.pending_key),
        { headers: { cookie: bobCookie } },
      );
      expect(bobGetCarolPending.status).toBe(404);

      const bobConfirmCarolPending = await app.request(API_PATHS.CONCEPTS_CONFIRM, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({
          pending_key: carolPending.pending_key,
          name: "CarolTerm",
          summary: "Unauthorized confirm",
          key_points: ["Point 1"],
        }),
      });
      expect(bobConfirmCarolPending.status).toBe(403);

      const bobBatchRejectCarol = await app.request(API_PATHS.CONCEPTS_BATCH_REJECT, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({ pending_keys: [carolPending.pending_key] }),
      });
      expect(bobBatchRejectCarol.status).toBe(403);

      // 9. Carol confirms her own pending concept -> concept detail evidence masking for Bob
      const carolConfirmRes = await app.request(API_PATHS.CONCEPTS_CONFIRM, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: carolCookie },
        body: JSON.stringify({
          pending_key: carolPending.pending_key,
          name: "CarolTerm",
          summary: "Carol official term",
          key_points: ["Carol key point 1"],
          domain_ids: [DEFAULT_DOMAIN_ID],
        }),
      });
      expect(carolConfirmRes.status).toBe(200);
      const confirmedJson = (await carolConfirmRes.json()) as { concept: { id: string } };
      const conceptId = confirmedJson.concept.id;

      // Bob views confirmed concept -> evidence path masked, title & excerpt preserved
      const bobConceptRes = await app.request(apiPathHelpers.conceptById(conceptId), {
        headers: { cookie: bobCookie },
      });
      expect(bobConceptRes.status).toBe(200);
      const bobConcept = (await bobConceptRes.json()) as {
        evidence: Array<{
          relative_path: string;
          can_open_source?: boolean;
          document_title?: string;
          excerpt: string;
        }>;
        evidence_by_document: Array<{
          relative_path: string;
          can_open_source?: boolean;
          document_title?: string;
        }>;
      };
      expect(bobConcept.evidence[0]!.can_open_source).toBe(false);
      expect(bobConcept.evidence[0]!.relative_path).toBe("");
      expect(bobConcept.evidence[0]!.document_title).toBe("Carol Private Note");
      expect(bobConcept.evidence[0]!.excerpt).toContain("CarolTerm");
      expect(bobConcept.evidence_by_document[0]!.can_open_source).toBe(false);
      expect(bobConcept.evidence_by_document[0]!.relative_path).toBe("");

      // Carol views her own confirmed concept -> can_open_source: true, relative_path exposed
      const carolConceptRes = await app.request(apiPathHelpers.conceptById(conceptId), {
        headers: { cookie: carolCookie },
      });
      expect(carolConceptRes.status).toBe(200);
      const carolConcept = (await carolConceptRes.json()) as {
        evidence: Array<{ relative_path: string; can_open_source?: boolean }>;
      };
      expect(carolConcept.evidence[0]!.can_open_source).toBe(true);
      expect(carolConcept.evidence[0]!.relative_path).toBe("carol-notes/carol-doc.md");

      // 10. PUT /api/domains/:id/stewards
      const bobStewardRes = await app.request(apiPathHelpers.domainStewards(DEFAULT_DOMAIN_ID), {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: bobCookie },
        body: JSON.stringify({ steward_user_ids: [bobUserId] }),
      });
      expect(bobStewardRes.status).toBe(403);

      const invalidStewardRes = await app.request(
        apiPathHelpers.domainStewards(DEFAULT_DOMAIN_ID),
        {
          method: "PUT",
          headers: { "content-type": "application/json", cookie: ownerCookie },
          body: JSON.stringify({ steward_user_ids: ["non-existent-user"] }),
        },
      );
      expect(invalidStewardRes.status).toBe(422);

      const validStewardRes = await app.request(apiPathHelpers.domainStewards(DEFAULT_DOMAIN_ID), {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ steward_user_ids: [bobUserId] }),
      });
      expect(validStewardRes.status).toBe(200);
      const stewardJson = (await validStewardRes.json()) as {
        domain: { steward_user_ids?: string[] };
      };
      expect(stewardJson.domain.steward_user_ids).toEqual([bobUserId]);

      // 11. GET /api/domains/:id/assets-tree (author isolated)
      const bobAssetsRes = await app.request(apiPathHelpers.domainAssetsTree(DEFAULT_DOMAIN_ID), {
        headers: { cookie: bobCookie },
      });
      expect(bobAssetsRes.status).toBe(200);
      const bobAssets = (await bobAssetsRes.json()) as {
        total: number;
        items: Array<{ id: string }>;
      };
      expect(bobAssets.total).toBe(1);
      expect(bobAssets.items.map((i) => i.id)).toEqual([bobDoc.id]);

      const ownerAssetsRes = await app.request(apiPathHelpers.domainAssetsTree(DEFAULT_DOMAIN_ID), {
        headers: { cookie: ownerCookie },
      });
      expect(ownerAssetsRes.status).toBe(200);
      const ownerAssets = (await ownerAssetsRes.json()) as { total: number };
      expect(ownerAssets.total).toBe(3);

      // 12. GET /api/concepts/:id/observability
      const obsRes = await app.request(apiPathHelpers.conceptObservability(conceptId), {
        headers: { cookie: bobCookie },
      });
      expect(obsRes.status).toBe(200);
      const obsJson = (await obsRes.json()) as {
        concept_id: string;
        drift_status: string;
        evidence_doc_count: number;
        created_by_user_id: string | null;
        created_by_display: string | null;
      };
      expect(obsJson.concept_id).toBe(conceptId);
      expect(obsJson.drift_status).toBe("synced");
      expect(obsJson.evidence_doc_count).toBe(1);
      expect(obsJson.created_by_user_id).toBe(carolUserId);
      expect(obsJson.created_by_display).toBe("Carol Contributor");

      // 13. GET /api/concepts/:id/activity
      const actRes = await app.request(apiPathHelpers.conceptActivity(conceptId), {
        headers: { cookie: bobCookie },
      });
      expect(actRes.status).toBe(200);
      const actJson = (await actRes.json()) as {
        events: Array<{
          target_id: string;
          actor_user_id: string;
          actor_display?: string;
        }>;
      };
      expect(actJson.events.length).toBeGreaterThanOrEqual(1);
      expect(actJson.events[0]!.target_id).toBe(conceptId);
      expect(actJson.events[0]!.actor_user_id).toBe(carolUserId);
      expect(actJson.events[0]!.actor_display).toBe("Carol Contributor");

      // 14. GET /api/concepts?group_by=file & GET /api/graph mask Carol's private path from Bob
      const listFileRes = await app.request(`${API_PATHS.CONCEPTS}?group_by=file`, {
        headers: { cookie: bobCookie },
      });
      expect(listFileRes.status).toBe(200);
      const listFileText = await listFileRes.text();
      expect(listFileText).not.toContain("members/carol/");

      const graphRes = await app.request(API_PATHS.GRAPH, {
        headers: { cookie: bobCookie },
      });
      expect(graphRes.status).toBe(200);
      const graphText = await graphRes.text();
      expect(graphText).not.toContain("members/carol/");

      // 15. Unowned (author_user_id === null) document is hidden from Contributor until claimed
      fs.writeFileSync(
        path.join(vault.realDir, "unowned-public.md"),
        "# 未认领文档\n\n待认领内容。\n",
        "utf8",
      );
      const scanUnownedRes = await app.request(API_PATHS.LIBRARY_SCAN, {
        method: "POST",
        headers: { cookie: ownerCookie },
      });
      expect(scanUnownedRes.status).toBe(200);
      const ownerTreeUnownedRes = await app.request(API_PATHS.DOCUMENTS_TREE, {
        headers: { cookie: ownerCookie },
      });
      const ownerAllDocs = (await ownerTreeUnownedRes.json()) as {
        items: Array<{ id: string; relative_path: string; author_user_id?: string | null }>;
      };
      const unownedDoc = ownerAllDocs.items.find((d) => d.relative_path === "unowned-public.md");
      expect(unownedDoc).toBeDefined();
      expect(unownedDoc?.author_user_id).toBe(ownerUserId);

      const bobTreeBeforeClaim = await app.request(API_PATHS.DOCUMENTS_TREE, {
        headers: { cookie: bobCookie },
      });
      expect(bobTreeBeforeClaim.status).toBe(200);
      expect(await bobTreeBeforeClaim.text()).not.toContain("unowned-public.md");

      const bobGetUnowned = await app.request(apiPathHelpers.documentById(unownedDoc!.id), {
        headers: { cookie: bobCookie },
      });
      expect(bobGetUnowned.status).toBe(404);

      // 16. canActorSeeAuthor contract: undefined (internal) -> true; anonymous / ai_consumer -> false
      expect(canActorSeeAuthor(undefined, carolUserId)).toBe(true);
      expect(canActorSeeAuthor({ kind: "anonymous" }, carolUserId)).toBe(false);
      expect(
        canActorSeeAuthor(
          { kind: "ai_consumer", token_id: "tok-1", scoped_domain_ids: [] },
          carolUserId,
        ),
      ).toBe(false);
    } finally {
      services.collab.close();
      vault.cleanup();
    }
  });
});
