import fs from "node:fs";
import path from "node:path";
import { API_PATHS, PendingConceptSchema, apiPathHelpers } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

describe("pending concept quarantine when source document moves into excluded directory", () => {
  it("hides llm_discovery pending concepts and blocks detail when their document moves into ignore_paths, and restores when moved back", async () => {
    const vault = createTempVault("cheeses-pending-move-");
    const activeDir = path.join(vault.realDir, "notes");
    const excludedDir = path.join(vault.realDir, "excluded");
    fs.mkdirSync(activeDir, { recursive: true });
    fs.mkdirSync(excludedDir, { recursive: true });
    const docRel = "notes/interview.md";
    const docAbs = path.join(vault.realDir, docRel);
    fs.writeFileSync(docAbs, "# 面试漫谈\n\n产品化自我介绍框架要点。\n", "utf8");

    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
    });

    try {
      await services.documents.scanLibrary();
      await services.ontology.addIgnorePath({ source_root: "default", path_prefix: "excluded" });

      const doc = services.store.getDocumentByRelPath(docRel);
      expect(doc).toBeDefined();
      const docId = doc!.document.id;

      // Simulate persisted llm_discovery pending concept with old relative_path snapshot
      services.store.upsertPendingConcept(
        PendingConceptSchema.parse({
          pending_key: "产品化自我介绍框架",
          name: "产品化自我介绍框架",
          certification: "pending",
          origin: "llm_discovery",
          evidence: [
            {
              document_id: docId,
              relative_path: docRel,
              content_hash: doc!.document.content_hash,
              locator: "L3",
              excerpt: "产品化自我介绍框架要点。",
            },
          ],
        }),
      );

      // Before move: visible in list and detail
      const listBefore = await app.request(`${API_PATHS.CONCEPTS}?status=pending`);
      expect(listBefore.status).toBe(200);
      const beforeBody = (await listBefore.json()) as { items: Array<{ pending_key?: string }> };
      expect(beforeBody.items.some((i) => i.pending_key === "产品化自我介绍框架")).toBe(true);

      // Move document into excluded dir and rescan
      const movedAbs = path.join(excludedDir, "interview.md");
      fs.renameSync(docAbs, movedAbs);
      const scanRes = await services.documents.scanLibrary();
      expect(scanRes.pending_count).toBe(0);

      // After move: hidden from pending list and 404 on detail
      const listAfter = await app.request(`${API_PATHS.CONCEPTS}?status=pending`);
      expect(listAfter.status).toBe(200);
      const afterBody = (await listAfter.json()) as { items: Array<{ pending_key?: string }> };
      expect(afterBody.items.some((i) => i.pending_key === "产品化自我介绍框架")).toBe(false);

      const detailAfter = await app.request(
        apiPathHelpers.conceptPendingByKey("产品化自我介绍框架"),
      );
      expect(detailAfter.status).toBe(404);

      // Move document back out of excluded dir and rescan: pending concept restores (ADR-071 ②)
      fs.renameSync(movedAbs, docAbs);
      const restoreScan = await services.documents.scanLibrary();
      expect(restoreScan.pending_count).toBe(1);

      const listRestored = await app.request(`${API_PATHS.CONCEPTS}?status=pending`);
      const restoredBody = (await listRestored.json()) as {
        items: Array<{ pending_key?: string }>;
      };
      expect(restoredBody.items.some((i) => i.pending_key === "产品化自我介绍框架")).toBe(true);
    } finally {
      services.collab.close();
    }
  });
});
