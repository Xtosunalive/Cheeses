import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { CommandService } from "../../src/core/command.js";
import { prepareIndexForOpen } from "../../src/core/sqlite-health.js";
import { SCHEMA_VERSION } from "../../src/core/sqlite-schema.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";
import { RemarkWikilinkDiscoverer } from "../../src/domains/discovery/index.js";
import { scanLibraryCore } from "../../src/domains/documents/scan.js";

describe("M35 index.sqlite 3.0.0 -> 3.6.0 原地升版与增量解析清理", () => {
  const tmpDirs: string[] = [];
  const openStores: SqliteFtsReadModelStore[] = [];

  afterEach(() => {
    for (const store of openStores) {
      store.close();
    }
    openStores.length = 0;
    for (const dir of tmpDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    tmpDirs.length = 0;
  });

  it("upgrades 3.0.0 in place to 3.6.0 while preserving runtime state and adding passage tables", () => {
    const vault = createTempVault("cheeses-v36-upgrade-");
    tmpDirs.push(vault.realDir);
    const dbPath = path.join(vault.realDir, ".cheeses", "index.sqlite");

    const init = new SqliteFtsReadModelStore(vault.realDir);
    init.insertAiRun({
      run_id: "run-v30",
      idempotency_key: "k-v30",
      task_type: "discovery",
      status: "completed",
      scope_doc_ids: ["doc-1"],
      doc_hashes: { "doc-1": "h-1" },
      pii_redacted_count: 0,
      pii_skipped_count: 0,
      filtered_hallucination_count: 0,
      error_message: null,
      started_at: "2026-12-08T10:00:00.000Z",
      finished_at: "2026-12-08T10:01:00.000Z",
    });
    init.close();

    const legacy = new Database(dbPath);
    legacy.exec(`
      DROP TABLE IF EXISTS passages;
      DROP TABLE IF EXISTS fts_passages;
      DROP TABLE IF EXISTS passage_links_index;
      UPDATE schema_meta SET value = '3.0.0' WHERE key = 'schema_version';
    `);
    legacy.close();

    expect(prepareIndexForOpen(dbPath)).toBe(true);

    const check = new Database(dbPath, { readonly: true });
    try {
      const ver = (
        check.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get() as {
          value: string;
        }
      ).value;
      expect(ver).toBe(SCHEMA_VERSION);
      expect(ver).toBe("3.6.0");

      const tables = new Set(
        (
          check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{
            name: string;
          }>
        ).map((r) => r.name),
      );
      expect(tables.has("passages")).toBe(true);
      expect(tables.has("fts_passages")).toBe(true);
      expect(tables.has("passage_links_index")).toBe(false);

      const runRow = check.prepare("SELECT run_id FROM ai_runs WHERE run_id = 'run-v30'").get() as {
        run_id: string;
      };
      expect(runRow.run_id).toBe("run-v30");
    } finally {
      check.close();
    }

    // 重复打开升级后的库不应误报损坏
    expect(prepareIndexForOpen(dbPath)).toBe(true);
  });

  it("incrementally parses documents and prunes orphan passages when documents are deleted", async () => {
    const vault = createTempVault("cheeses-v36-incremental-");
    tmpDirs.push(vault.realDir);
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "a.md"),
      "# Alpha\n\n缓存雪崩防护方案。",
      "utf8",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "b.md"),
      "# Beta\n\n待删除文档内容。",
      "utf8",
    );

    const store = new SqliteFtsReadModelStore(vault.realDir);
    openStores.push(store);
    const command = new CommandService(vault.realDir, store);
    const discoverer = new RemarkWikilinkDiscoverer();
    await scanLibraryCore(vault.realDir, store, command, discoverer);

    expect(store.documentsById.size).toBe(2);
    const dbPath = path.join(vault.realDir, ".cheeses", "index.sqlite");
    const check1 = new Database(dbPath, { readonly: true });
    const count1 = (check1.prepare("SELECT COUNT(*) AS cnt FROM passages").get() as { cnt: number })
      .cnt;
    check1.close();
    expect(count1).toBe(2);

    fs.rmSync(path.join(vault.realDir, "notes", "b.md"));
    await scanLibraryCore(vault.realDir, store, command, discoverer);
    expect(store.documentsById.size).toBe(1);

    const check2 = new Database(dbPath, { readonly: true });
    const count2 = (check2.prepare("SELECT COUNT(*) AS cnt FROM passages").get() as { cnt: number })
      .cnt;
    const ftsCount2 = (
      check2.prepare("SELECT COUNT(*) AS cnt FROM fts_passages").get() as { cnt: number }
    ).cnt;
    check2.close();
    expect(count2).toBe(1);
    expect(ftsCount2).toBe(1);

    // 校验 fts_passages 缺失时 prepareIndexForOpen 拦截并返回 false
    const dropFts = new Database(dbPath);
    dropFts.exec("DROP TABLE fts_passages");
    dropFts.close();
    expect(prepareIndexForOpen(dbPath)).toBe(false);
  });

  it("refreshes legacy anchors once on unchanged documents without changing passage IDs", async () => {
    const vault = createTempVault("cheeses-v36-anchors-");
    tmpDirs.push(vault.realDir);
    fs.writeFileSync(path.join(vault.realDir, "event.md"), "故障 HX-09。");
    const store = new SqliteFtsReadModelStore(vault.realDir);
    openStores.push(store);
    await scanLibraryCore(
      vault.realDir,
      store,
      new CommandService(vault.realDir, store),
      new RemarkWikilinkDiscoverer(),
    );
    const db = new Database(path.join(vault.realDir, ".cheeses", "index.sqlite"));
    try {
      const id = db.prepare("SELECT passage_id FROM passages").pluck().get() as string;
      db.exec(`DELETE FROM schema_meta WHERE key = 'passage_parser_revision';
        UPDATE passages SET anchors_json = '{}';
        DELETE FROM fts_passages;`);
      await store.rebuildFromDisk();
      expect(store.passages.getById(id)?.anchors.codes).toEqual(["hx-09"]);
      expect(
        store.passages.queryFts('anchors_text : "hx-09"', 10).map((row) => row.passage_id),
      ).toEqual([id]);
      expect(store.passages.syncIncremental(store.documentsById.values()).updatedDocs).toBe(0);
    } finally {
      db.close();
    }
  });

  it("populates empty passages table for unchanged docs on first scan and reflects renames without ghost hits", async () => {
    const vault = createTempVault("cheeses-v36-rename-");
    tmpDirs.push(vault.realDir);
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    const md = "# 限流策略\n\n令牌桶算法适合突发流量整形。";
    const oldPath = path.join(vault.realDir, "notes", "old-name.md");
    fs.writeFileSync(oldPath, md, "utf8");

    const store = new SqliteFtsReadModelStore(vault.realDir);
    openStores.push(store);
    const command = new CommandService(vault.realDir, store);
    const discoverer = new RemarkWikilinkDiscoverer();
    await scanLibraryCore(vault.realDir, store, command, discoverer);

    // 模拟空 passages 表 + 未变动文档：清空 passages / fts_passages 后重扫首轮即可查
    const dbPath = path.join(vault.realDir, ".cheeses", "index.sqlite");
    const wipe = new Database(dbPath);
    wipe.exec("DELETE FROM passages; DELETE FROM fts_passages;");
    wipe.close();

    await store.rebuildFromDisk();
    const afterRebuild = new Database(dbPath, { readonly: true });
    const restoredCount = (
      afterRebuild.prepare("SELECT COUNT(*) AS cnt FROM passages").get() as { cnt: number }
    ).cnt;
    afterRebuild.close();
    expect(restoredCount).toBe(1);

    // 纯改名：同内容改名后 passages 仍保留且 documents 呈新路径
    const newPath = path.join(vault.realDir, "notes", "renamed.md");
    fs.renameSync(oldPath, newPath);
    await scanLibraryCore(vault.realDir, store, command, discoverer);
    const docs = [...store.documentsById.values()];
    expect(docs).toHaveLength(1);
    expect(docs[0]?.document.relative_path).toBe("notes/renamed.md");
  });
});
