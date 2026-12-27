import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  API_PATHS,
  type AuthContext,
  ConceptDetailResponseSchema,
  DocumentDetailResponseSchema,
  ListConceptsResponseSchema,
  apiPathHelpers,
} from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import type { RuntimeDocument } from "../../../src/core/read-model.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";
import { buildDocumentMentionsProjection } from "../../../src/domains/documents/document-mentions.js";
import { McpReadGate } from "../../../src/domains/mcp/read-gate.js";
import { evaluateEvidenceWithCache } from "../../../src/domains/ontology/evidence-anchor-cache.js";

const tmpDirs: string[] = [];

function makeTempLibrary(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-v314-w1-"));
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

describe("v3.14 W1 read-time content-addressed anchoring (ADR-134)", () => {
  it("aligns concept detail, document mentions, MCP get_concept_evidence & get_source_excerpt after top-line insertion", async () => {
    const libDir = makeTempLibrary();
    const docPath = path.join(libDir, "arch.md");
    const doomedPath = path.join(libDir, "doomed.md");
    fs.writeFileSync(
      docPath,
      "# 架构说明\n\n所有正式知识落盘经单一串行队列原子执行。\n重复示警句子。\n待改写原句。\n",
      "utf8",
    );
    fs.writeFileSync(doomedPath, "# 即将删除\n\n将被删除的来源句子。\n", "utf8");

    const { app, services } = createApp({ libraryRealDir: libDir, watcherEnabled: false });
    try {
      expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);
      const doc = services.store
        .listDocuments()
        .find((d) => d.document.relative_path === "arch.md")!;
      const doomedDoc = services.store
        .listDocuments()
        .find((d) => d.document.relative_path === "doomed.md")!;

      const domRes = await app.request(API_PATHS.DOMAINS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "架构域" }),
      });
      const { domain } = (await domRes.json()) as { domain: { id: string } };
      await app.request(API_PATHS.SETTINGS_ACCESS_POLICY, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mcp_exposure: { allowed_domain_ids: [domain.id] } }),
      });

      const createConcept = async (
        name: string,
        sourceDoc: typeof doc,
        locator: string,
        excerpt: string,
      ) => {
        const res = await app.request(API_PATHS.CONCEPTS, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name,
            summary: `${name}简介`,
            key_points: ["要点"],
            domain_ids: [domain.id],
            evidence: [
              {
                document_id: sourceDoc.document.id,
                relative_path: sourceDoc.document.relative_path,
                content_hash: sourceDoc.document.content_hash,
                locator,
                excerpt,
              },
            ],
          }),
        });
        expect(res.status).toBe(200);
        return ((await res.json()) as { concept: { id: string } }).concept.id;
      };

      const shiftedId = await createConcept(
        "串行落盘",
        doc,
        "L3",
        "所有正式知识落盘经单一串行队列原子执行。",
      );
      const dupId = await createConcept("重复句概念", doc, "L4", "重复示警句子。");
      const rewrittenId = await createConcept("改写句概念", doc, "L5", "待改写原句。");
      const deletedId = await createConcept("已删源概念", doomedDoc, "L3", "将被删除的来源句子。");

      // 文首插入 2 行，复制「重复示警句子。」成两行，改写「待改写原句。」，并删除 doomed.md
      fs.writeFileSync(
        docPath,
        "新增前言第一行\n新增前言第二行\n# 架构说明\n\n所有正式知识落盘经单一串行队列原子执行。\n重复示警句子。\n重复示警句子。\n彻底改写后的新表达。\n",
        "utf8",
      );
      fs.unlinkSync(doomedPath);
      expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);

      // 1. 概念列表 & 详情：shiftedId -> fresh + resolved_locator="L5"（保留旧 locator="L3"）
      const list = ListConceptsResponseSchema.parse(
        await (await app.request(`${API_PATHS.CONCEPTS}?status=certified`)).json(),
      );
      expect(list.items.find((c) => c.id === shiftedId)?.freshness).toBe("fresh");
      expect(list.items.find((c) => c.id === dupId)?.freshness).toBe("source_changed");

      const detail = ConceptDetailResponseSchema.parse(
        await (await app.request(apiPathHelpers.conceptById(shiftedId))).json(),
      );
      expect(detail.freshness).toBe("fresh");
      expect(detail.evidence[0]?.locator).toBe("L3");
      expect(detail.evidence[0]?.resolved_locator).toBe("L5");
      expect(detail.evidence_by_document?.[0]?.items[0]?.resolved_locator).toBe("L5");

      const dupDetail = ConceptDetailResponseSchema.parse(
        await (await app.request(apiPathHelpers.conceptById(dupId))).json(),
      );
      expect(dupDetail.freshness).toBe("source_changed");
      expect(dupDetail.evidence[0]?.resolved_locator).toBeUndefined();

      // 2. 文档右栏（document-mentions）：shiftedId 绑定到 L5，dupId 回退旧 L4
      const docDetail = DocumentDetailResponseSchema.parse(
        await (await app.request(apiPathHelpers.documentById(doc.document.id))).json(),
      );
      const shiftedMention = docDetail.mentioned_concepts.find((m) => m.id === shiftedId);
      expect(shiftedMention?.locator).toBe("L5");
      expect(shiftedMention?.lines).toEqual([5]);
      expect(shiftedMention?.evidence_lines).toEqual([5]);
      expect(docDetail.line_bindings?.L5?.some((b) => b.concept_id === shiftedId)).toBe(true);
      expect(docDetail.line_bindings?.L3).toBeUndefined();

      const dupMention = docDetail.mentioned_concepts.find((m) => m.id === dupId);
      expect(dupMention?.locator).toBe("L4");

      // 3. MCP get_concept_evidence & get_source_excerpt（用旧/新 locator 均可查）
      const mcpGate = new McpReadGate({
        store: services.store,
        resolveRetentionDays: () => 30,
      });
      const mcpId = { provider: "mcp_stdio" as const, actor: "AIConsumer" as const };
      const mcpEv = await mcpGate.getConceptEvidence(mcpId, shiftedId);
      expect(mcpEv.status).toBe("FOUND");
      if (mcpEv.status === "FOUND") {
        expect(mcpEv.evidence[0]?.locator).toBe("L3");
        expect(mcpEv.evidence[0]?.resolved_locator).toBe("L5");
        expect(mcpEv.evidence[0]?.freshness).toBe("fresh");
      }

      const byOld = await mcpGate.getSourceExcerpt(mcpId, {
        concept_id: shiftedId,
        document_id: doc.document.id,
        locator: "L3",
      });
      const byNew = await mcpGate.getSourceExcerpt(mcpId, {
        concept_id: shiftedId,
        document_id: doc.document.id,
        locator: "L5",
      });
      for (const res of [byOld, byNew]) {
        expect(res.status).toBe("FOUND");
        if (res.status === "FOUND") {
          expect(res.locator).toBe("L3");
          expect(res.resolved_locator).toBe("L5");
          expect(res.line).toBe(5);
          expect(res.freshness).toBe("fresh");
        }
      }

      // 重复句在 MCP 同样亮灯 source_changed + drifted=true，且无 resolved_locator
      const dupMcpEv = await mcpGate.getConceptEvidence(mcpId, dupId);
      if (dupMcpEv.status === "FOUND") {
        expect(dupMcpEv.evidence[0]?.freshness).toBe("source_changed");
        expect(dupMcpEv.evidence[0]?.resolved_locator).toBeUndefined();
      }
      const dupExcerpt = await mcpGate.getSourceExcerpt(mcpId, {
        concept_id: dupId,
        document_id: doc.document.id,
        locator: "L4",
      });
      if (dupExcerpt.status === "FOUND") {
        expect(dupExcerpt.freshness).toBe("source_changed");
        expect(dupExcerpt.drifted).toBe(true);
        expect(dupExcerpt.resolved_locator).toBeUndefined();
      }

      // 4. 防掩盖红线：acknowledgeDocument 仅刷新 sources.yaml 基线，绝不消除真改写/重复/删除警示
      const ackRes = await app.request(apiPathHelpers.documentAcknowledge(doc.document.id), {
        method: "POST",
      });
      expect(ackRes.status).toBe(200);

      for (const staleId of [dupId, rewrittenId]) {
        const staleAfterAck = ConceptDetailResponseSchema.parse(
          await (await app.request(apiPathHelpers.conceptById(staleId))).json(),
        );
        expect(staleAfterAck.freshness).toBe("source_changed");
        expect(staleAfterAck.evidence[0]?.freshness).toBe("source_changed");

        const staleMcpEv = await mcpGate.getConceptEvidence(mcpId, staleId);
        expect(staleMcpEv.status).toBe("FOUND");
        if (staleMcpEv.status === "FOUND") {
          expect(staleMcpEv.evidence[0]?.freshness).toBe("source_changed");
          expect(staleMcpEv.evidence[0]?.resolved_locator).toBeUndefined();
        }
      }

      const dupExcerptAfterAck = await mcpGate.getSourceExcerpt(mcpId, {
        concept_id: dupId,
        document_id: doc.document.id,
        locator: "L4",
      });
      expect(dupExcerptAfterAck.status).toBe("FOUND");
      if (dupExcerptAfterAck.status === "FOUND") {
        expect(dupExcerptAfterAck.freshness).toBe("source_changed");
        expect(dupExcerptAfterAck.drifted).toBe(true);
      }

      const rewrittenExcerptAfterAck = await mcpGate.getSourceExcerpt(mcpId, {
        concept_id: rewrittenId,
        document_id: doc.document.id,
        locator: "L5",
      });
      expect(rewrittenExcerptAfterAck.status).toBe("FOUND");
      if (rewrittenExcerptAfterAck.status === "FOUND") {
        expect(rewrittenExcerptAfterAck.freshness).toBe("source_changed");
        expect(rewrittenExcerptAfterAck.drifted).toBe(true);
        expect(rewrittenExcerptAfterAck.resolved_locator).toBeUndefined();
      }

      const deletedAfterAck = ConceptDetailResponseSchema.parse(
        await (await app.request(apiPathHelpers.conceptById(deletedId))).json(),
      );
      expect(deletedAfterAck.freshness).toBe("source_deleted");
      expect(deletedAfterAck.evidence[0]?.freshness).toBe("source_deleted");
      const deletedMcp = await mcpGate.getConcept(mcpId, deletedId);
      expect(deletedMcp.status).toBe("FOUND");
      if (deletedMcp.status === "FOUND") {
        expect(deletedMcp.concept.freshness).toBe("source_deleted");
        expect(deletedMcp.concept.stale_evidence_count).toBe(1);
      }

      // 而唯一平移的概念在文档同步确认后恢复 drifted=false
      const shiftedExcerptAfterAck = await mcpGate.getSourceExcerpt(mcpId, {
        concept_id: shiftedId,
        document_id: doc.document.id,
        locator: "L5",
      });
      if (shiftedExcerptAfterAck.status === "FOUND") {
        expect(shiftedExcerptAfterAck.freshness).toBe("fresh");
        expect(shiftedExcerptAfterAck.drifted).toBe(false);
        expect(shiftedExcerptAfterAck.line).toBe(5);
      }
    } finally {
      closeStoreIfPossible(services.store);
    }
  });

  it("caches per (store, doc_id, doc_content_hash), invalidates on hash change, and isolates across stores", async () => {
    const dirA = makeTempLibrary();
    const dirB = makeTempLibrary();
    const storeA = new SqliteFtsReadModelStore(dirA);
    const storeB = new SqliteFtsReadModelStore(dirB);
    try {
      await storeA.rebuildFromDisk();
      await storeB.rebuildFromDisk();

      let markdownReads = 0;
      let currentMarkdown = "插行\n目标唯一句\n";
      const makeRuntimeDoc = (hash: string): RuntimeDocument => ({
        document: {
          id: "doc-cache",
          relative_path: "notes/cache.md",
          title: "cache",
          content_hash: hash,
          acknowledged_hash: "hash-v1",
          status: "drifted",
          source_root: "default",
          mount_status: "mounted",
          excluded_by_blacklist: false,
          ingested_at: new Date().toISOString(),
          acknowledged_at: new Date().toISOString(),
        },
        get content_markdown() {
          markdownReads += 1;
          return currentMarkdown;
        },
        wikilinks: [],
      });

      const evidence = {
        document_id: "doc-cache",
        relative_path: "notes/cache.md",
        content_hash: "hash-v1",
        locator: "L1",
        excerpt: "目标唯一句",
      };

      const docV2 = makeRuntimeDoc("hash-v2");
      const first = evaluateEvidenceWithCache(storeA, evidence, docV2);
      const second = evaluateEvidenceWithCache(storeA, evidence, docV2);
      expect(first).toEqual({ status: "fresh", resolvedLocator: "L2" });
      expect(second).toEqual({ status: "fresh", resolvedLocator: "L2" });
      expect(markdownReads).toBe(1);

      // 文档哈希变化 -> 缓存自动失效并重算
      currentMarkdown = "第一行\n第二行\n目标唯一句\n";
      const docV3 = makeRuntimeDoc("hash-v3");
      const third = evaluateEvidenceWithCache(storeA, evidence, docV3);
      expect(third).toEqual({ status: "fresh", resolvedLocator: "L3" });
      expect(markdownReads).toBe(2);

      // 切库（新 store 实例）-> 缓存隔离，不复用 storeA 结果
      const otherStoreRes = evaluateEvidenceWithCache(storeB, evidence, docV3);
      expect(otherStoreRes).toEqual({ status: "fresh", resolvedLocator: "L3" });
      expect(markdownReads).toBe(3);

      // 防缓存毒化：content_markdown 缺失时返回 source_changed，但绝不写入缓存；
      // 后续以同 content_hash + 有效 content_markdown 调用仍能解析出 fresh + resolvedLocator
      const missingMarkdownDoc: RuntimeDocument = {
        ...makeRuntimeDoc("hash-v4"),
        content_markdown: undefined,
      };
      const withoutLines = evaluateEvidenceWithCache(storeA, evidence, missingMarkdownDoc);
      expect(withoutLines.status).toBe("source_changed");
      expect(withoutLines.resolvedLocator).toBeUndefined();

      currentMarkdown = "插行1\n插行2\n插行3\n目标唯一句\n";
      const recoveredSameHash = evaluateEvidenceWithCache(
        storeA,
        evidence,
        makeRuntimeDoc("hash-v4"),
      );
      expect(recoveredSameHash).toEqual({ status: "fresh", resolvedLocator: "L4" });
    } finally {
      storeA.close();
      storeB.close();
    }
  });

  it("never leaks resolved_locator or drift signals for excluded or unauthorized documents across all read paths", async () => {
    const libDir = makeTempLibrary();
    fs.mkdirSync(path.join(libDir, "members/alice"), { recursive: true });
    fs.mkdirSync(path.join(libDir, "secret"), { recursive: true });
    const alicePath = path.join(libDir, "members/alice/note.md");
    const secretPath = path.join(libDir, "secret/hidden.md");
    fs.writeFileSync(alicePath, "爱丽丝私有句\n", "utf8");
    fs.writeFileSync(secretPath, "排除目录私有句\n", "utf8");

    const { app, services } = createApp({ libraryRealDir: libDir, watcherEnabled: false });
    try {
      expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);
      const docs = services.store.listDocuments();
      const aliceDoc = docs.find((d) => d.document.relative_path === "members/alice/note.md")!;
      const secretDoc = docs.find((d) => d.document.relative_path === "secret/hidden.md")!;

      // 归属 alice 文档给 usr-alice
      services.store.setRuntimeDocument({
        ...aliceDoc,
        document: { ...aliceDoc.document, author_user_id: "usr-alice" },
      });

      const domRes = await app.request(API_PATHS.DOMAINS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "隔离域" }),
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
          name: "隔离测试概念",
          summary: "验证无权与排除目录零泄露",
          key_points: ["安全隔离"],
          domain_ids: [domain.id],
          evidence: [
            {
              document_id: aliceDoc.document.id,
              relative_path: aliceDoc.document.relative_path,
              content_hash: aliceDoc.document.content_hash,
              locator: "L1",
              excerpt: "爱丽丝私有句",
            },
            {
              document_id: secretDoc.document.id,
              relative_path: secretDoc.document.relative_path,
              content_hash: secretDoc.document.content_hash,
              locator: "L1",
              excerpt: "排除目录私有句",
            },
          ],
        }),
      });
      expect(createRes.status).toBe(200);
      const { concept } = (await createRes.json()) as { concept: { id: string } };

      // 插入前置行改变两者位置，并把 secret/ 加入 ignore_paths
      fs.writeFileSync(alicePath, "前置插入行\n爱丽丝私有句\n", "utf8");
      fs.writeFileSync(secretPath, "前置插入行\n排除目录私有句\n", "utf8");
      expect(
        (
          await app.request(API_PATHS.SETTINGS_IGNORE_PATHS, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ path_prefix: "secret" }),
          })
        ).status,
      ).toBe(200);
      expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);
      const latestAlice = services.store.getDocumentById(aliceDoc.document.id)!;
      services.store.setRuntimeDocument({
        ...latestAlice,
        document: { ...latestAlice.document, author_user_id: "usr-alice" },
      });

      // 非 alice 且非 owner 的 contributor：不得在概念详情看到 alice 或 secret 的 resolved_locator
      const bobAuth: AuthContext = {
        kind: "user",
        account_id: "acc-bob",
        user_id: "usr-bob",
        system_role: "contributor",
        steward_domain_ids: [],
      };
      const bobDetail = services.ontology.getConceptDetail(concept.id, bobAuth);
      expect(bobDetail.freshness).toBe("fresh");
      for (const ev of bobDetail.evidence) {
        expect(ev.freshness).toBe("fresh");
        expect(ev.resolved_locator).toBeUndefined();
      }

      // document-mentions 对无权/排除文档同样回退旧 locator（绝不泄露 L2）
      const bobMentions = buildDocumentMentionsProjection({
        documentId: aliceDoc.document.id,
        discoveredMentions: [],
        certifiedConcepts: [services.store.getConceptById(concept.id)!.concept],
        pendingConcepts: [],
        ignorePaths: services.store.getOntology().ignore_paths,
        resolveDoc: (docId) => services.store.getDocumentById(docId)?.document,
        store: services.store,
        actor: bobAuth,
      });
      expect(bobMentions.mentioned_concepts[0]?.locator).toBe("L1");

      // MCP 对排除目录绝不匹配新 locator，也绝不暴露
      const mcpGate = new McpReadGate({
        store: services.store,
        resolveRetentionDays: () => 30,
      });
      const mcpId = { provider: "mcp_stdio" as const, actor: "AIConsumer" as const };
      const mcpEv = await mcpGate.getConceptEvidence(mcpId, concept.id);
      if (mcpEv.status === "FOUND") {
        expect(mcpEv.evidence.some((e) => e.document_id === secretDoc.document.id)).toBe(false);
      }
      const blockedNewLocator = await mcpGate.getSourceExcerpt(mcpId, {
        concept_id: concept.id,
        document_id: secretDoc.document.id,
        locator: "L2",
      });
      expect(blockedNewLocator.status).toBe("NOT_FOUND");
    } finally {
      closeStoreIfPossible(services.store);
    }
  });

  it("flags a same-line duplicate excerpt as source_changed without leaking a resolved locator", async () => {
    const libDir = makeTempLibrary();
    const docPath = path.join(libDir, "arch.md");
    const sentence = "同一行重复原句";
    fs.writeFileSync(docPath, `# 架构说明\n\n${sentence}\n`, "utf8");

    const { app, services } = createApp({ libraryRealDir: libDir, watcherEnabled: false });
    try {
      expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);
      const doc = services.store
        .listDocuments()
        .find((d) => d.document.relative_path === "arch.md")!;

      const domRes = await app.request(API_PATHS.DOMAINS, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "同重复句域" }),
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
          name: "同行重复句概念",
          summary: "验证同一行内原句重复时不得猜测定位",
          key_points: ["重复拒绝"],
          domain_ids: [domain.id],
          evidence: [
            {
              document_id: doc.document.id,
              relative_path: doc.document.relative_path,
              content_hash: doc.document.content_hash,
              locator: "L3",
              excerpt: sentence,
            },
          ],
        }),
      });
      expect(createRes.status).toBe(200);
      const { concept } = (await createRes.json()) as { concept: { id: string } };

      fs.writeFileSync(docPath, `# 架构说明\n\n${sentence}${sentence}\n`, "utf8");
      expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);

      const detail = ConceptDetailResponseSchema.parse(
        await (await app.request(apiPathHelpers.conceptById(concept.id))).json(),
      );
      expect(detail.freshness).toBe("source_changed");
      expect(detail.evidence[0]?.freshness).toBe("source_changed");
      expect(detail.evidence[0]?.resolved_locator).toBeUndefined();

      const mcpGate = new McpReadGate({
        store: services.store,
        resolveRetentionDays: () => 30,
      });
      const mcpId = { provider: "mcp_stdio" as const, actor: "AIConsumer" as const };
      const mcpEv = await mcpGate.getConceptEvidence(mcpId, concept.id);
      expect(mcpEv.status).toBe("FOUND");
      if (mcpEv.status === "FOUND") {
        expect(mcpEv.evidence[0]?.freshness).toBe("source_changed");
        expect(mcpEv.evidence[0]?.resolved_locator).toBeUndefined();
      }

      const excerpt = await mcpGate.getSourceExcerpt(mcpId, {
        concept_id: concept.id,
        document_id: doc.document.id,
        locator: "L3",
      });
      expect(excerpt.status).toBe("FOUND");
      if (excerpt.status === "FOUND") {
        expect(excerpt.freshness).toBe("source_changed");
        expect(excerpt.resolved_locator).toBeUndefined();
        expect(excerpt.drifted).toBe(true);
      }
    } finally {
      closeStoreIfPossible(services.store);
    }
  });
});
