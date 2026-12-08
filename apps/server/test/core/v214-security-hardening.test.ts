import { type CheesesError, DEFAULT_DOMAIN_ID, LOCAL_OWNER_AUTH_CONTEXT } from "@cheeses/shared";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { readDocumentPiiMarksOp } from "../../src/core/sqlite-ai-ops.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * v2.1.4 安全收口回归测试：
 * 1. `readDocumentPiiMarksOp` 仅在首次建表/缺列初始化态返回空映射，数据库关闭/I/O/损坏异常必须 fail-closed 抛错；
 * 2. `DomainService` 级联回写概念 `domain_ids` 时，若概念路径越出主库沙箱必须抛 403，绝不静默跳过。
 */
describe("v2.1.4 security hardening regressions", () => {
  it("readDocumentPiiMarksOp returns empty map before documents table exists, reads marks, and fails closed on db errors", () => {
    const db = new Database(":memory:");
    try {
      // Fresh DB without `documents` table: allowed init fallback
      expect(readDocumentPiiMarksOp(db).size).toBe(0);

      // Table exists with persisted PII mark
      db.exec(
        "CREATE TABLE documents (id TEXT PRIMARY KEY, pii_tagged INTEGER NOT NULL, pii_hit_summary TEXT NOT NULL)",
      );
      db.prepare("INSERT INTO documents (id, pii_tagged, pii_hit_summary) VALUES (?, ?, ?)").run(
        "doc-1",
        1,
        "phone×1",
      );
      const marks = readDocumentPiiMarksOp(db);
      expect(marks.size).toBe(1);
      expect(marks.get("doc-1")).toEqual({ pii_tagged: true, pii_hit_summary: "phone×1" });
    } finally {
      db.close();
    }

    // Closed DB simulates runtime SQLite failure: must throw instead of silently dropping PII marks
    expect(() => readDocumentPiiMarksOp(db)).toThrow();
  });

  it("DomainService throws 403 instead of swallowing sandbox escape during concept domain cascade write", async () => {
    const vault = createTempVault("cheeses-v214-sandbox-");
    const { services } = createApp({
      libraryRealDir: vault.realDir,
      watcherEnabled: false,
      authMode: "disabled_local_only",
    });
    try {
      await services.system.initializeOnBoot();
      const created = await services.command.createConcept(
        {
          name: "沙箱测试概念",
          aliases: [],
          summary: "验证域级联回写路径越界必抛 403。",
          key_points: ["越界必拦"],
          tags: [],
          properties: {},
          domain_ids: [DEFAULT_DOMAIN_ID],
        },
        LOCAL_OWNER_AUTH_CONTEXT,
      );
      const conceptId = created.concept.id;
      const runtime = services.store.getConceptById(conceptId);
      expect(runtime).toBeDefined();

      // Simulate corrupted/tampered relative note_path escaping the library sandbox
      const origGetConceptById = services.store.getConceptById.bind(services.store);
      services.store.getConceptById = (id: string) => {
        const rec = origGetConceptById(id);
        if (!rec || id !== conceptId) return rec;
        return {
          ...rec,
          concept: { ...rec.concept, note_path: "../escaped-outside-vault.md" },
        };
      };

      await expect(
        services.domains.createDomain(
          {
            name: "越界测试域",
            description: "测试级联写概念越界拦截",
            match_tags: [],
            linked_doc_ids: [],
            linked_dir_prefixes: [],
            linked_concept_ids: [conceptId],
          },
          LOCAL_OWNER_AUTH_CONTEXT,
        ),
      ).rejects.toMatchObject({
        status: 403,
      } satisfies Partial<CheesesError>);
    } finally {
      if (services.store instanceof SqliteFtsReadModelStore) {
        services.store.close();
      }
      services.collab.close();
    }
  });
});
