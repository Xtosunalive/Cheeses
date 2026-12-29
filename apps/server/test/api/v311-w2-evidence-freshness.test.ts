import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AI_CONSUMER_AUTH_CONTEXT,
  API_PATHS,
  ConceptDetailResponseSchema,
  ListConceptsResponseSchema,
  apiPathHelpers,
} from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { McpReadGate } from "../../src/domains/mcp/read-gate.js";

const tmpDirs: string[] = [];

function makeTempLibrary(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-v311-w2-"));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

function closeStoreIfPossible(store: unknown): void {
  if (
    store &&
    typeof store === "object" &&
    "close" in store &&
    typeof (store as { close?: unknown }).close === "function"
  ) {
    (store as { close: () => void }).close();
  }
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("v3.11 W2 evidence freshness, L1 refresh & MCP freshness passthrough", () => {
  it("detects source_changed/source_deleted, refreshes via L1 endpoint with 409/422/403 guards, and passes freshness through MCP", async () => {
    const libDir = makeTempLibrary();
    const docPath = path.join(libDir, "queue.md");
    fs.writeFileSync(docPath, "# 并发约定\n\n所有正式知识落盘经单一串行队列原子执行。\n", "utf8");

    const { app, services } = createApp({ libraryRealDir: libDir, watcherEnabled: false });
    try {
      // 1. Scan & create a certified concept linked to L3 of queue.md
      const scanRes = await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" });
      expect(scanRes.status).toBe(200);
      const doc = services.store
        .listDocuments()
        .find((d) => d.document.relative_path === "queue.md");
      expect(doc).toBeDefined();

      // Create custom domain and open it to MCP
      const domRes = await app.request(API_PATHS.DOMAINS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "系统架构" }),
      });
      expect(domRes.status).toBe(200);
      const { domain } = (await domRes.json()) as { domain: { id: string } };
      await app.request(API_PATHS.SETTINGS_ACCESS_POLICY, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mcp_exposure: { allowed_domain_ids: [domain.id] },
        }),
      });

      const createRes = await app.request(API_PATHS.CONCEPTS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "串行写队列",
          summary: "正式知识落盘经单一串行队列原子执行。",
          key_points: ["原子落盘"],
          domain_ids: [domain.id],
          evidence: [
            {
              document_id: doc!.document.id,
              relative_path: doc!.document.relative_path,
              content_hash: doc!.document.content_hash,
              locator: "L3",
              excerpt: "所有正式知识落盘经单一串行队列原子执行。",
            },
          ],
        }),
      });
      expect(createRes.status).toBe(200);
      const { concept, file_sha256 } = (await createRes.json()) as {
        concept: { id: string };
        file_sha256: string;
      };

      // Initially fresh in list
      const initialList = ListConceptsResponseSchema.parse(
        await (await app.request(`${API_PATHS.CONCEPTS}?status=certified`)).json(),
      );
      expect(initialList.items.find((c) => c.id === concept.id)?.freshness).toBe("fresh");

      // 2. Rewrite L3 in queue.md and rescan -> source_changed
      fs.writeFileSync(
        docPath,
        "# 并发约定\n\n写入请求经单一串行队列与文件哈希乐观锁顺序落盘。\n",
        "utf8",
      );
      expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);

      const driftedList = ListConceptsResponseSchema.parse(
        await (await app.request(`${API_PATHS.CONCEPTS}?status=certified`)).json(),
      );
      expect(driftedList.items.find((c) => c.id === concept.id)?.freshness).toBe("source_changed");

      const driftedDetail = ConceptDetailResponseSchema.parse(
        await (await app.request(apiPathHelpers.conceptById(concept.id))).json(),
      );
      expect(driftedDetail.freshness).toBe("source_changed");
      expect(driftedDetail.evidence[0]?.freshness).toBe("source_changed");
      expect(driftedDetail.evidence[0]?.drift_diff?.current_excerpt).toBeNull();
      expect(driftedDetail.evidence[0]?.drift_diff?.current_locator).toBeNull();

      // MCP concept tools expose source_changed freshness
      const mcpGate = new McpReadGate({
        store: services.store,
        resolveRetentionDays: () => 30,
      });
      const mcpIdentity = { provider: "mcp_stdio" as const, actor: "AIConsumer" as const };
      const mcpSearch = await mcpGate.searchConcepts(mcpIdentity, {
        query: "串行写队列",
        limit: 10,
        offset: 0,
      });
      expect(mcpSearch.concepts[0]?.freshness).toBe("source_changed");
      expect(mcpSearch.concepts[0]?.stale_evidence_count).toBe(1);

      const mcpGet = await mcpGate.getConcept(mcpIdentity, concept.id);
      expect(mcpGet.status).toBe("FOUND");
      if (mcpGet.status === "FOUND") {
        expect(mcpGet.concept.freshness).toBe("source_changed");
      }

      const mcpEv = await mcpGate.getConceptEvidence(mcpIdentity, concept.id);
      expect(mcpEv.status).toBe("FOUND");
      if (mcpEv.status === "FOUND") {
        expect(mcpEv.evidence[0]?.freshness).toBe("source_changed");
      }

      const mcpExcerpt = await mcpGate.getSourceExcerpt(mcpIdentity, {
        concept_id: concept.id,
        document_id: doc!.document.id,
        locator: "L3",
      });
      expect(mcpExcerpt.status).toBe("FOUND");
      if (mcpExcerpt.status === "FOUND") {
        expect(mcpExcerpt.freshness).toBe("source_changed");
      }

      // 2b. AI consumer and unauthorized contributor are rejected with 403 on L1 refresh
      const docAfterRewrite = services.store
        .listDocuments()
        .find((d) => d.document.relative_path === "queue.md")!;
      await expect(
        services.ontology.refreshConceptEvidence(
          concept.id,
          {
            document_id: doc!.document.id,
            locator: "L3",
            expected_file_sha256: file_sha256,
            expected_source_content_hash: docAfterRewrite.document.content_hash,
          },
          AI_CONSUMER_AUTH_CONTEXT,
        ),
      ).rejects.toMatchObject({ status: 403, code: "ROLE_FORBIDDEN" });

      const otherContributorAuth = {
        kind: "user" as const,
        account_id: "acc-other",
        user_id: "usr-other-contributor",
        system_role: "contributor" as const,
        steward_domain_ids: [],
      };
      await expect(
        services.ontology.refreshConceptEvidence(
          concept.id,
          {
            document_id: doc!.document.id,
            locator: "L3",
            expected_file_sha256: file_sha256,
            expected_source_content_hash: docAfterRewrite.document.content_hash,
          },
          otherContributorAuth,
        ),
      ).rejects.toMatchObject({ status: 403, code: "ROLE_FORBIDDEN" });

      // 3. Real concurrent PATCH makes previous file_sha256 stale -> must return 409 (never silently 200 merge)
      const patchRes = await app.request(apiPathHelpers.conceptById(concept.id), {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "串行写队列",
          summary: "正式知识落盘经单一串行队列原子执行。",
          key_points: ["原子落盘"],
          tags: ["并发"],
          domain_ids: [domain.id],
          expected_file_sha256: file_sha256,
        }),
      });
      expect(patchRes.status).toBe(200);
      const patchedWrite = (await patchRes.json()) as { file_sha256: string };

      const conflictRes = await app.request(apiPathHelpers.conceptEvidenceRefresh(concept.id), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          document_id: doc!.document.id,
          locator: "L3",
          expected_file_sha256: file_sha256,
          expected_source_content_hash: docAfterRewrite.document.content_hash,
        }),
      });
      expect(conflictRes.status).toBe(409);

      // 4. Valid refresh with latest file_sha256 + source hash updates baseline -> freshness returns to fresh
      const refreshRes = await app.request(apiPathHelpers.conceptEvidenceRefresh(concept.id), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          document_id: doc!.document.id,
          locator: "L3",
          expected_file_sha256: patchedWrite.file_sha256,
          expected_source_content_hash: docAfterRewrite.document.content_hash,
        }),
      });
      expect(refreshRes.status).toBe(200);
      const refreshedWrite = (await refreshRes.json()) as { file_sha256: string };

      const freshDetail = ConceptDetailResponseSchema.parse(
        await (await app.request(apiPathHelpers.conceptById(concept.id))).json(),
      );
      expect(freshDetail.freshness).toBe("fresh");
      expect(freshDetail.evidence[0]?.excerpt).toBe(
        "写入请求经单一串行队列与文件哈希乐观锁顺序落盘。",
      );

      // 5. Delete source document -> source_deleted & refresh rejected with 422
      fs.unlinkSync(docPath);
      expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);

      const deletedDetail = ConceptDetailResponseSchema.parse(
        await (await app.request(apiPathHelpers.conceptById(concept.id))).json(),
      );
      expect(deletedDetail.freshness).toBe("source_deleted");
      expect(deletedDetail.evidence[0]?.freshness).toBe("source_deleted");

      const deletedRefresh = await app.request(apiPathHelpers.conceptEvidenceRefresh(concept.id), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          document_id: doc!.document.id,
          locator: "L3",
          expected_file_sha256: refreshedWrite.file_sha256,
          expected_source_content_hash: docAfterRewrite.document.content_hash,
        }),
      });
      expect(deletedRefresh.status).toBe(422);
      // 6. P1-03: MCP and Web stay consistent when only non-evidence line changes (both fresh)
      // and when unique source is deleted (both source_deleted, stale_evidence_count = 1)
      const deletedMcpSearch = await mcpGate.searchConcepts(mcpIdentity, {
        query: "串行写队列",
        limit: 10,
        offset: 0,
      });
      expect(deletedMcpSearch.concepts[0]?.freshness).toBe("source_deleted");
      expect(deletedMcpSearch.concepts[0]?.stale_evidence_count).toBe(1);

      // P2-03: Activity log records Chinese summary for concept.evidence.refresh
      const actRes = await app.request(apiPathHelpers.conceptActivity(concept.id));
      expect(actRes.status).toBe(200);
      const actBody = (await actRes.json()) as {
        events: Array<{ event_type: string; summary: string }>;
      };
      const refreshEv = actBody.events.find((e) => e.event_type === "concept.evidence.refresh");
      expect(refreshEv?.summary).toBe("同步来源引用");
    } finally {
      closeStoreIfPossible(services.store);
    }
  });

  it("rejects colliding locator shift without dropping sibling evidence (P1-01), rejects stale source hash (P1-02), and aligns MCP freshness on unrelated edits (P1-03)", async () => {
    const libDir = makeTempLibrary();
    const docPath = path.join(libDir, "multi.md");
    fs.writeFileSync(docPath, "# 标题\n第一条核心定义。\n第二条核心定义。\n", "utf8");

    const { app, services } = createApp({ libraryRealDir: libDir, watcherEnabled: false });
    try {
      expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);
      const doc = services.store
        .listDocuments()
        .find((d) => d.document.relative_path === "multi.md")!;

      const domRes = await app.request(API_PATHS.DOMAINS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "核心域" }),
      });
      const { domain } = (await domRes.json()) as { domain: { id: string } };
      await app.request(API_PATHS.SETTINGS_ACCESS_POLICY, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mcp_exposure: { allowed_domain_ids: [domain.id] } }),
      });

      const createRes = await app.request(API_PATHS.CONCEPTS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "双证据概念",
          summary: "包含两条同文档引用的概念。",
          key_points: ["双证据"],
          domain_ids: [domain.id],
          evidence: [
            {
              document_id: doc.document.id,
              relative_path: doc.document.relative_path,
              content_hash: doc.document.content_hash,
              locator: "L2",
              excerpt: "第一条核心定义。",
            },
            {
              document_id: doc.document.id,
              relative_path: doc.document.relative_path,
              content_hash: doc.document.content_hash,
              locator: "L3",
              excerpt: "第二条核心定义。",
            },
          ],
        }),
      });
      expect(createRes.status).toBe(200);
      const created = (await createRes.json()) as {
        concept: { id: string; ontology_version: number };
        file_sha256: string;
      };

      // P1-03: Edit only unrelated heading line (L1); L2 & L3 unchanged -> Web and MCP both fresh
      fs.writeFileSync(docPath, "# 修改后的标题\n第一条核心定义。\n第二条核心定义。\n", "utf8");
      expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);
      const detailAfterHeading = ConceptDetailResponseSchema.parse(
        await (await app.request(apiPathHelpers.conceptById(created.concept.id))).json(),
      );
      expect(detailAfterHeading.freshness).toBe("fresh");

      const mcpGate = new McpReadGate({
        store: services.store,
        resolveRetentionDays: () => 30,
      });
      const mcpIdentity = { provider: "mcp_stdio" as const, actor: "AIConsumer" as const };
      const mcpAfterHeading = await mcpGate.searchConcepts(mcpIdentity, {
        query: "双证据概念",
        limit: 10,
        offset: 0,
      });
      expect(mcpAfterHeading.concepts[0]?.freshness).toBe("fresh");
      expect(mcpAfterHeading.concepts[0]?.stale_evidence_count).toBe(0);

      // P1-01: Insert a line before L2 -> L2 shifts to L3, L3 shifts to L4
      fs.writeFileSync(
        docPath,
        "# 修改后的标题\n新增前言行。\n第一条核心定义。\n第二条核心定义。\n",
        "utf8",
      );
      expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);
      const docAfterInsert = services.store
        .listDocuments()
        .find((d) => d.document.relative_path === "multi.md")!;

      // Syncing L2 -> L3 collides with existing L3: MUST reject 422 (locator validation error, not 409 disk conflict)
      const collideRes = await app.request(
        apiPathHelpers.conceptEvidenceRefresh(created.concept.id),
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            document_id: doc.document.id,
            locator: "L2",
            new_locator: "L3",
            expected_file_sha256: created.file_sha256,
            expected_source_content_hash: docAfterInsert.document.content_hash,
          }),
        },
      );
      expect(collideRes.status).toBe(422);
      const collideBody = (await collideRes.json()) as {
        error: { details?: Array<{ field?: string }> };
      };
      expect(collideBody.error.details?.[0]?.field).toBe("new_locator");
      const afterCollide = ConceptDetailResponseSchema.parse(
        await (await app.request(apiPathHelpers.conceptById(created.concept.id))).json(),
      );
      expect(afterCollide.evidence).toHaveLength(2);
      expect(afterCollide.concept.ontology_version).toBe(created.concept.ontology_version);

      // P1-02: Missing expected_source_content_hash MUST be rejected with 422 and zero writes
      const missingSourceHashRes = await app.request(
        apiPathHelpers.conceptEvidenceRefresh(created.concept.id),
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            document_id: doc.document.id,
            locator: "L3",
            new_locator: "L4",
            expected_file_sha256: created.file_sha256,
          }),
        },
      );
      expect(missingSourceHashRes.status).toBe(422);
      const afterMissingHash = ConceptDetailResponseSchema.parse(
        await (await app.request(apiPathHelpers.conceptById(created.concept.id))).json(),
      );
      expect(afterMissingHash.concept.ontology_version).toBe(created.concept.ontology_version);

      // P1-02: Source changes again while client still holds old expected_source_content_hash -> 409 zero write
      fs.writeFileSync(
        docPath,
        "# 修改后的标题\n新增前言行。\n第一条核心定义。\n第二条已改版定义。\n",
        "utf8",
      );
      expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);
      const docAfterSecondEdit = services.store
        .listDocuments()
        .find((d) => d.document.relative_path === "multi.md")!;

      const staleSourceRes = await app.request(
        apiPathHelpers.conceptEvidenceRefresh(created.concept.id),
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            document_id: doc.document.id,
            locator: "L3",
            new_locator: "L4",
            expected_file_sha256: created.file_sha256,
            expected_source_content_hash: docAfterInsert.document.content_hash,
          }),
        },
      );
      expect(staleSourceRes.status).toBe(409);
      const staleSourceBody = (await staleSourceRes.json()) as {
        error: { details?: Array<{ field?: string }> };
      };
      expect(staleSourceBody.error.details?.[0]?.field).toBe("expected_source_content_hash");

      // Syncing L3 -> L4 first, then L2 -> L3 with latest source hash succeeds cleanly with 2 items preserved
      const syncB = await app.request(apiPathHelpers.conceptEvidenceRefresh(created.concept.id), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          document_id: doc.document.id,
          locator: "L3",
          new_locator: "L4",
          expected_file_sha256: created.file_sha256,
          expected_source_content_hash: docAfterSecondEdit.document.content_hash,
        }),
      });
      expect(syncB.status).toBe(200);
      const writeB = (await syncB.json()) as { file_sha256: string };

      const syncA = await app.request(apiPathHelpers.conceptEvidenceRefresh(created.concept.id), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          document_id: doc.document.id,
          locator: "L2",
          new_locator: "L3",
          expected_file_sha256: writeB.file_sha256,
          expected_source_content_hash: docAfterSecondEdit.document.content_hash,
        }),
      });
      expect(syncA.status).toBe(200);
      const finalDetail = ConceptDetailResponseSchema.parse(
        await (await app.request(apiPathHelpers.conceptById(created.concept.id))).json(),
      );
      expect(finalDetail.evidence).toHaveLength(2);
      expect(finalDetail.freshness).toBe("fresh");
    } finally {
      closeStoreIfPossible(services.store);
    }
  });

  it("never leaks excluded-directory source freshness or content through MCP concept tools", async () => {
    const libDir = makeTempLibrary();
    fs.mkdirSync(path.join(libDir, "public"), { recursive: true });
    fs.mkdirSync(path.join(libDir, "private"), { recursive: true });
    const pubPath = path.join(libDir, "public/pub.md");
    const privPath = path.join(libDir, "private/secret.md");
    fs.writeFileSync(pubPath, "# 公开\n\n公开说明保持不变。\n", "utf8");
    fs.writeFileSync(privPath, "# 隐私\n\n内部原始记录。\n", "utf8");

    const { app, services } = createApp({ libraryRealDir: libDir, watcherEnabled: false });
    try {
      expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);
      const docs = services.store.listDocuments();
      const pubDoc = docs.find((d) => d.document.relative_path === "public/pub.md")!;
      const privDoc = docs.find((d) => d.document.relative_path === "private/secret.md")!;

      const domRes = await app.request(API_PATHS.DOMAINS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "公开域" }),
      });
      const { domain } = (await domRes.json()) as { domain: { id: string } };
      await app.request(API_PATHS.SETTINGS_ACCESS_POLICY, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mcp_exposure: { allowed_domain_ids: [domain.id] },
        }),
      });

      const createRes = await app.request(API_PATHS.CONCEPTS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "混合来源概念",
          summary: "同时引用公开与随后被排除目录的概念。",
          key_points: ["测试隔离"],
          domain_ids: [domain.id],
          evidence: [
            {
              document_id: pubDoc.document.id,
              relative_path: pubDoc.document.relative_path,
              content_hash: pubDoc.document.content_hash,
              locator: "L3",
              excerpt: "公开说明保持不变。",
            },
            {
              document_id: privDoc.document.id,
              relative_path: privDoc.document.relative_path,
              content_hash: privDoc.document.content_hash,
              locator: "L3",
              excerpt: "内部原始记录。",
            },
          ],
        }),
      });
      expect(createRes.status).toBe(200);
      const { concept } = (await createRes.json()) as { concept: { id: string } };

      // Modify private file, then exclude private/ directory and rescan
      fs.writeFileSync(privPath, "# 隐私\n\n机密内容已变更。\n", "utf8");
      const blRes = await app.request(API_PATHS.SETTINGS_IGNORE_PATHS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path_prefix: "private" }),
      });
      expect(blRes.status).toBe(200);
      expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);

      const mcpGate = new McpReadGate({
        store: services.store,
        resolveRetentionDays: () => 30,
      });
      const mcpIdentity = { provider: "mcp_stdio" as const, actor: "AIConsumer" as const };
      const mcpSearch = await mcpGate.searchConcepts(mcpIdentity, {
        query: "混合来源概念",
        limit: 10,
        offset: 0,
      });
      // Excluded private evidence must not flip MCP freshness to source_changed / source_deleted
      expect(mcpSearch.concepts[0]?.freshness).toBe("fresh");
      expect(mcpSearch.concepts[0]?.stale_evidence_count).toBe(0);

      const mcpEv = await mcpGate.getConceptEvidence(mcpIdentity, concept.id);
      expect(mcpEv.status).toBe("FOUND");
      if (mcpEv.status === "FOUND") {
        expect(mcpEv.evidence).toHaveLength(1);
        expect(mcpEv.evidence[0]?.document_id).toBe(pubDoc.document.id);
        expect(mcpEv.evidence[0]?.freshness).toBe("fresh");
      }

      const mcpExcerpt = await mcpGate.getSourceExcerpt(mcpIdentity, {
        concept_id: concept.id,
        document_id: privDoc.document.id,
        locator: "L3",
      });
      expect(mcpExcerpt.status).toBe("NOT_FOUND");
    } finally {
      closeStoreIfPossible(services.store);
    }
  });
});
