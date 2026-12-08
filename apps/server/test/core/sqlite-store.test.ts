import fs from "node:fs";
import path from "node:path";
import { DEFAULT_DOMAIN_ID, type SourceDocument, normalizeTerm } from "@cheeses/shared";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { CommandService } from "../../src/core/command.js";
import { parseConceptFile, serializeConceptMarkdown } from "../../src/core/loader-concepts.js";
import { sha256Hex } from "../../src/core/loader-truth.js";
import type { RuntimeConcept, RuntimeDocument } from "../../src/core/read-model.js";
import { SCHEMA_VERSION } from "../../src/core/sqlite-schema.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * M4/M5 contract 06 §五 gates: startup self-heal (corruption states + SCHEMA_VERSION=2
 * promotion), write-through consistency, ⌘K search invariants, M5 sync_logs ledger
 * (append/list DESC/prune 200/survive rebuild), and blacklist projection behavior.
 * All indexes run isolated under os.tmpdir().
 */

const openVaults: string[] = [];
const openStores: SqliteFtsReadModelStore[] = [];

afterEach(() => {
  for (const store of openStores.splice(0)) {
    store.close();
  }
  while (openVaults.length > 0) {
    const dir = openVaults.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeVault(): { realDir: string } {
  const vault = createTempVault("cheeses-sqlite-store-");
  openVaults.push(vault.realDir);
  return { realDir: vault.realDir };
}

function trackedStore(realDir: string): SqliteFtsReadModelStore {
  const store = new SqliteFtsReadModelStore(realDir);
  openStores.push(store);
  return store;
}

function makeRuntimeDocument(
  id: string,
  relativePath: string,
  title: string,
  markdown: string,
  wikilinkTargets: string[] = [],
): RuntimeDocument {
  const now = new Date().toISOString();
  const document: SourceDocument = {
    id,
    relative_path: relativePath,
    title,
    content_hash: `sha256:${id}`,
    acknowledged_hash: `sha256:${id}`,
    status: "synced",
    source_root: "default",
    mount_status: "mounted",
    excluded_by_blacklist: false,
    ingested_at: now,
    acknowledged_at: now,
  };
  return {
    document,
    content_markdown: markdown,
    wikilinks: wikilinkTargets.map((target, index) => ({
      raw: `[[${target}]]`,
      target,
      line: index + 1,
      excerpt: `[[${target}]]`,
    })),
  };
}

function makeRuntimeConcept(input: {
  id: string;
  name: string;
  aliases?: string[];
  summary?: string;
  keyPoints?: string[];
  properties?: Record<string, string | number | boolean>;
  tags?: string[];
  lifecycle?: "active" | "retired";
  evidence?: RuntimeConcept["concept"]["evidence"];
}): RuntimeConcept {
  const frontmatter = {
    spec_version: "1.0" as const,
    id: input.id,
    domain_ids: [DEFAULT_DOMAIN_ID],
    name: input.name,
    aliases: input.aliases ?? [],
    summary: input.summary ?? `${input.name} 简介`,
    tags: input.tags ?? [],
    certification: "certified" as const,
    ontology_version: 1,
    properties: input.properties ?? {},
    evidence: input.evidence ?? [],
    lifecycle: input.lifecycle ?? ("active" as const),
  };
  const body = `\n# ${input.name}\n\n## 要点\n${(input.keyPoints ?? [`${input.name} 要点`]).map((p) => `- ${p}`).join("\n")}\n\n## 说明与思考\n`;
  return parseConceptFile(serializeConceptMarkdown(frontmatter, body), `concepts/${input.name}.md`);
}

function openRawDb(realDir: string): Database.Database {
  return new Database(path.join(realDir, ".cheeses/index.sqlite"), { readonly: true });
}

describe("core/sqlite-store (index.sqlite derived read model, contract 06 §五)", () => {
  it("self-heals from all three corruption states (missing file, garbage bytes, tampered schema_version) with zero truth loss", async () => {
    // Seed truth: 1 concept + 1 document + 1 permanent rejection in decisions.yaml
    const { realDir } = makeVault();
    fs.mkdirSync(path.join(realDir, "notes"), { recursive: true });
    const noteBody = "# 自愈笔记\n大模型按 token 切分词元。\n";
    fs.writeFileSync(path.join(realDir, "notes/heal.md"), noteBody, "utf8");

    const store = trackedStore(realDir);
    await store.rebuildFromDisk();
    const command = new CommandService(realDir, store);
    const created = await command.createConcept({
      name: "自愈概念",
      summary: "验证索引损坏自愈",
      key_points: ["缺失或损坏自动重建"],
      aliases: ["HealConcept"],
      tags: [],
      properties: {},
    });
    await command.upsertSourceDocument(
      {
        id: "doc-heal-1",
        relative_path: "notes/heal.md",
        title: "自愈笔记",
        acknowledged_hash: `sha256:${"x".repeat(64)}`,
        ingested_at: new Date().toISOString(),
        acknowledged_at: new Date().toISOString(),
      },
      { content_hash: `sha256:${"x".repeat(64)}`, status: "synced", content_markdown: noteBody },
    );
    store.upsertPendingConcept({
      pending_key: normalizeTerm("噪音词"),
      name: "噪音词",
      certification: "pending",
      evidence: [
        {
          document_id: "doc-heal-1",
          relative_path: "notes/heal.md",
          content_hash: `sha256:${"x".repeat(64)}`,
          locator: "L2",
          excerpt: "噪音词",
        },
      ],
    });
    await command.rejectPendingConcept(normalizeTerm("噪音词"));
    expect(store.getDecisions()).toHaveLength(1);
    store.close();

    // State A: index file deleted on disk -> recreated empty then rebuilt
    fs.rmSync(path.join(realDir, ".cheeses/index.sqlite"), { force: true });
    const storeA = trackedStore(realDir);
    const rebuiltA = await storeA.rebuildFromDisk();
    expect(rebuiltA.load_error).toBeNull();
    expect(rebuiltA.concepts_count).toBe(1);
    expect(rebuiltA.documents_count).toBe(1);
    expect(storeA.getConceptById(created.concept.id)).toBeDefined();
    expect(storeA.getDecisions()).toHaveLength(1);
    expect(storeA.search({ q: "自愈概念", limit: 10 }).concepts).toHaveLength(1);
    storeA.close();

    // State B: index file overwritten with garbage bytes -> discarded and rebuilt
    fs.writeFileSync(
      path.join(realDir, ".cheeses/index.sqlite"),
      Buffer.from("not a sqlite db"),
      "utf8",
    );
    const storeB = trackedStore(realDir);
    const rebuiltB = await storeB.rebuildFromDisk();
    expect(rebuiltB.load_error).toBeNull();
    expect(rebuiltB.concepts_count).toBe(1);
    expect(rebuiltB.documents_count).toBe(1);
    expect(storeB.getDecisions()).toHaveLength(1);
    expect(storeB.search({ q: "词元", limit: 10 }).documents).toHaveLength(1);
    storeB.close();

    // State C: schema_version tampered -> discarded and rebuilt
    const storeC = trackedStore(realDir);
    storeC.close();
    const raw = new Database(path.join(realDir, ".cheeses/index.sqlite"));
    raw.prepare("UPDATE schema_meta SET value = '999' WHERE key = 'schema_version'").run();
    raw.close();
    const storeD = trackedStore(realDir);
    const rebuiltD = await storeD.rebuildFromDisk();
    expect(rebuiltD.concepts_count).toBe(1);
    const check = new Database(path.join(realDir, ".cheeses/index.sqlite"), { readonly: true });
    expect(
      (
        check.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get() as {
          value: string;
        }
      ).value,
    ).toBe(SCHEMA_VERSION);
    check.close();

    // 契约铁律：自愈重建绝不触碰真身（concept 页与 decisions.yaml 零丢失）
    expect(fs.existsSync(path.join(realDir, created.concept.note_path))).toBe(true);
  });

  it("writes through every mutation to index.sqlite within one transaction and survives reopen", async () => {
    const { realDir } = makeVault();
    const store = trackedStore(realDir);
    await store.rebuildFromDisk();

    store.setRuntimeDocument(
      makeRuntimeDocument("doc-1", "notes/kafka.md", "Kafka 笔记", "# Kafka 笔记\n顺序写盘。\n"),
    );
    store.setRuntimeConcept(
      makeRuntimeConcept({
        id: "c-1",
        name: "死信队列",
        aliases: ["DLQ"],
        summary: "隔离消费失败消息的专用队列",
        keyPoints: ["防止毒丸消息"],
        properties: { 协议: "Kafka" },
        tags: ["消息"],
        evidence: [
          {
            document_id: "doc-1",
            relative_path: "notes/kafka.md",
            content_hash: "sha256:doc-1",
            locator: "L2",
            excerpt: "死信队列",
          },
        ],
      }),
    );
    store.setRuntimeRelation({
      id: "rel-1",
      source_id: "c-1",
      target_id: "c-1",
      relation_type: "DEPENDS_ON",
      rationale: "自指仅用于写穿验证",
      evidence: [],
      assertion_origin: "explicit_human",
      certification: "certified",
      lifecycle: "active",
      ontology_version: 2,
      created_at: new Date().toISOString(),
    });
    store.upsertPendingConcept({
      pending_key: normalizeTerm("候选词"),
      name: "候选词",
      certification: "pending",
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "notes/kafka.md",
          content_hash: "sha256:doc-1",
          locator: "L2",
          excerpt: "候选词",
        },
      ],
    });
    store.setOntologyVersion(7);
    store.setLastScannedAt("2026-12-03T00:00:00.000Z");
    store.setLastSyncedAt("2026-12-03T00:00:00.000Z");

    // Direct SQL assertions: every plain table + both FTS5 tables received the write-through rows
    const db = openRawDb(realDir);
    expect((db.prepare("SELECT COUNT(*) n FROM documents").get() as { n: number }).n).toBe(1);
    expect((db.prepare("SELECT COUNT(*) n FROM concepts").get() as { n: number }).n).toBe(1);
    expect((db.prepare("SELECT COUNT(*) n FROM concept_domains").get() as { n: number }).n).toBe(1);
    expect((db.prepare("SELECT COUNT(*) n FROM concept_properties").get() as { n: number }).n).toBe(
      1,
    );
    expect((db.prepare("SELECT COUNT(*) n FROM concept_evidence").get() as { n: number }).n).toBe(
      1,
    );
    expect((db.prepare("SELECT COUNT(*) n FROM relations").get() as { n: number }).n).toBe(1);
    expect((db.prepare("SELECT COUNT(*) n FROM pending_concepts").get() as { n: number }).n).toBe(
      1,
    );
    expect((db.prepare("SELECT COUNT(*) n FROM fts_concepts").get() as { n: number }).n).toBe(1);
    expect((db.prepare("SELECT COUNT(*) n FROM fts_documents").get() as { n: number }).n).toBe(1);
    expect(
      (
        db.prepare("SELECT value FROM schema_meta WHERE key = 'ontology_version'").get() as {
          value: string;
        }
      ).value,
    ).toBe("7");
    expect(
      (
        db.prepare("SELECT value FROM schema_meta WHERE key = 'last_synced_at'").get() as {
          value: string;
        }
      ).value,
    ).toBe("2026-12-03T00:00:00.000Z");
    // M5：同步胶囊「最后同步时间」跨进程镜像（内存 meta + schema_meta 双落点）
    expect(store.getMeta().lastSyncedAt).toBe("2026-12-03T00:00:00.000Z");
    // 契约默认不变量列按默认值落库
    const docRow = db
      .prepare(
        "SELECT excluded_by_blacklist, mount_status, sync_status FROM documents WHERE id = 'doc-1'",
      )
      .get() as { excluded_by_blacklist: number; mount_status: string; sync_status: string };
    expect(docRow.excluded_by_blacklist).toBe(0);
    expect(docRow.mount_status).toBe("mounted");
    expect(docRow.sync_status).toBe("synced");
    db.close();

    // Removal write-through: delete concept + document -> tables and FTS drop the rows
    store.removeRuntimeConcept("c-1");
    store.removeRuntimeDocument("doc-1");
    const db2 = openRawDb(realDir);
    expect((db2.prepare("SELECT COUNT(*) n FROM concepts").get() as { n: number }).n).toBe(0);
    expect((db2.prepare("SELECT COUNT(*) n FROM concept_evidence").get() as { n: number }).n).toBe(
      0,
    );
    expect((db2.prepare("SELECT COUNT(*) n FROM fts_concepts").get() as { n: number }).n).toBe(0);
    expect((db2.prepare("SELECT COUNT(*) n FROM fts_documents").get() as { n: number }).n).toBe(0);
    db2.close();
  });

  it("searches CJK substrings, free properties, aliases, and document bodies with L{n} locators", async () => {
    const { realDir } = makeVault();
    const store = trackedStore(realDir);
    await store.rebuildFromDisk();

    store.setRuntimeConcept(
      makeRuntimeConcept({
        id: "c-token",
        name: "词元化",
        aliases: ["Tokenization"],
        summary: "把文本切成词元的分词过程",
        keyPoints: ["大模型按 token 切分词元"],
        properties: { 规范: "RFC 7519", 传递位置: "Authorization Header" },
        tags: ["分词"],
      }),
    );
    store.setRuntimeConcept(
      makeRuntimeConcept({ id: "c-other", name: "无关概念", summary: "毫无关联" }),
    );
    store.setRuntimeDocument(
      makeRuntimeDocument(
        "doc-1",
        "notes/llm.md",
        "LLM 学习笔记",
        "# LLM 学习笔记\n大模型按 token 切分词元。\n鉴权令牌遵循 RFC 7519 规范。\n",
      ),
    );

    // 1) 中文子串命中：查询「词元」必须命中「大模型按 token 切分词元」（unicode61 不切 CJK，靠写侧分段）
    const cjk = store.search({ q: "词元", limit: 20 });
    expect(cjk.concepts.some((hit) => hit.id === "c-token" && hit.match_field === "name")).toBe(
      true,
    );
    const bodyHit = cjk.documents.find((hit) => hit.id === "doc-1");
    expect(bodyHit).toBeDefined();
    expect(bodyHit?.locator).toBe("L2");
    expect(bodyHit?.snippet).toContain("大模型按 token 切分词元");

    // 2) 自由属性值命中：查询「RFC 7519」直达概念并带 L3 行号
    const prop = store.search({ q: "RFC 7519", limit: 20 });
    expect(prop.concepts[0]?.id).toBe("c-token");
    expect(prop.concepts[0]?.match_field).toBe("property");
    expect(prop.concepts[0]?.snippet).toContain("RFC 7519");
    expect(prop.documents[0]?.id).toBe("doc-1");
    expect(prop.documents[0]?.locator).toBe("L3");

    // 3) 别名命中：查询 Tokenization → alias 字段
    const alias = store.search({ q: "Tokenization", limit: 20 });
    expect(alias.concepts[0]?.id).toBe("c-token");
    expect(alias.concepts[0]?.match_field).toBe("alias");

    // 4) 文档正文命中（拉丁词 + 前缀匹配）
    const bodyLatin = store.search({ q: "鉴权令牌", limit: 20 });
    expect(bodyLatin.documents[0]?.id).toBe("doc-1");
    expect(bodyLatin.documents[0]?.locator).toBe("L3");

    // 5) limit 生效
    const limited = store.search({ q: "词元", limit: 1 });
    expect(limited.concepts).toHaveLength(1);
  });

  it("keeps default invariants (pending searchable, retired concepts filtered, blacklisted docs out of FTS)", async () => {
    const { realDir } = makeVault();
    const store = trackedStore(realDir);
    await store.rebuildFromDisk();

    store.upsertPendingConcept({
      pending_key: normalizeTerm("待确认词"),
      name: "待确认词",
      certification: "pending",
      evidence: [
        {
          document_id: "doc-x",
          relative_path: "notes/x.md",
          content_hash: "sha256:x",
          locator: "L1",
          excerpt: "待确认词",
        },
      ],
    });
    store.setRuntimeConcept(makeRuntimeConcept({ id: "c-live", name: "活跃概念" }));
    store.setRuntimeConcept(
      makeRuntimeConcept({ id: "c-retired", name: "停用概念", lifecycle: "retired" }),
    );

    // pending 候选概念经内存 pending map 参与检索
    const pendingHit = store.search({ q: "待确认词", limit: 20 });
    expect(pendingHit.concepts[0]?.pending_key).toBe(normalizeTerm("待确认词"));
    expect(pendingHit.concepts[0]?.certification).toBe("pending");

    // 默认不变量：retired 概念不命中
    const invariant = store.search({ q: "停用概念", limit: 20 });
    expect(invariant.concepts).toHaveLength(0);

    // 默认不变量：excluded_by_blacklist=1 / mount_status='unmounted' 的文档不入 fts_documents。
    // M4 写穿恒写默认值；此处按 M5 将写入的终态直接落库模拟（documents 行带黑名单/卸载位，
    // 且不产生 FTS 行——正是写穿不变量过滤的产物），验证召回只走不变量过滤后的 FTS 表。
    store.setRuntimeDocument(
      makeRuntimeDocument("doc-live", "notes/live.md", "活跃文档", "正文出现普通词组。\n"),
    );
    const raw = new Database(path.join(realDir, ".cheeses/index.sqlite"));
    raw
      .prepare(
        "INSERT INTO documents (id, source_root, relative_path, dir_path, title, content_hash, acknowledged_hash, sync_status, mount_status, excluded_by_blacklist, source_tags_json, wikilinks_json, last_scanned_at) VALUES ('doc-bl', 'default', 'notes/bl.md', 'notes', '黑名单文档', NULL, 'sha256:bl', 'synced', 'unmounted', 1, '[]', '[]', '2026-12-03T00:00:00.000Z')",
      )
      .run();
    const blFts = raw
      .prepare("SELECT COUNT(*) n FROM fts_documents WHERE document_id = 'doc-bl'")
      .get() as { n: number };
    const blRow = raw
      .prepare("SELECT excluded_by_blacklist b, mount_status m FROM documents WHERE id = 'doc-bl'")
      .get() as { b: number; m: string };
    raw.close();
    expect(blRow.b).toBe(1);
    expect(blRow.m).toBe("unmounted");
    expect(blFts.n).toBe(0);

    // 未入 FTS 的黑名单/卸载文档永远无法被正文召回；不变量内文档正常召回
    const search = store.search({ q: "普通词组", limit: 20 });
    expect(search.documents).toHaveLength(1);
    expect(search.documents[0]?.id).toBe("doc-live");
    expect(search.documents[0]?.locator).toBe("L1");
  });

  it("wakeup recalls unlinked historical documents with exact locators and excludes bound/double-linked docs", async () => {
    const { realDir } = makeVault();
    const store = trackedStore(realDir);
    await store.rebuildFromDisk();

    // doc-bound: already bound via evidence[] -> excluded
    store.setRuntimeDocument(
      makeRuntimeDocument("doc-bound", "notes/bound.md", "已绑定文档", "词元是分词的基本单位。\n"),
    );
    // doc-linked: wikilink already points at the concept name -> excluded (未建双链近似)
    store.setRuntimeDocument(
      makeRuntimeDocument("doc-linked", "notes/linked.md", "已建链文档", "见 [[词元]] 说明。\n", [
        "词元",
      ]),
    );
    // doc-free: plain-text mention, unlinked -> suggested with L2 locator
    store.setRuntimeDocument(
      makeRuntimeDocument(
        "doc-free",
        "notes/free.md",
        "未关联文档",
        "# 未关联文档\n早期的词元方案基于空格切分。\n",
      ),
    );
    // doc-alias: mention of the alias -> suggested
    store.setRuntimeDocument(
      makeRuntimeDocument(
        "doc-alias",
        "notes/alias.md",
        "别名提及文档",
        "别名提及 Tokenization 历史。\n",
      ),
    );

    store.setRuntimeConcept(
      makeRuntimeConcept({
        id: "c-token",
        name: "词元",
        aliases: ["Tokenization"],
        evidence: [
          {
            document_id: "doc-bound",
            relative_path: "notes/bound.md",
            content_hash: "sha256:doc-bound",
            locator: "L1",
            excerpt: "词元是分词的基本单位。",
          },
        ],
      }),
    );

    const wakeup = store.wakeup("c-token");
    expect(wakeup.concept_id).toBe("c-token");
    expect(wakeup.name).toBe("词元");
    const suggestedIds = wakeup.suggestions.map((s) => s.document_id);
    expect(suggestedIds).not.toContain("doc-bound");
    expect(suggestedIds).not.toContain("doc-linked");
    expect(suggestedIds).toContain("doc-free");
    expect(suggestedIds).toContain("doc-alias");
    const freeSuggestion = wakeup.suggestions.find((s) => s.document_id === "doc-free");
    expect(freeSuggestion?.locator).toBe("L2");
    expect(freeSuggestion?.excerpt).toContain("词元方案");
    expect(freeSuggestion?.source_root).toBe("default");

    // 上限 10 条
    for (let i = 0; i < 12; i++) {
      store.setRuntimeDocument(
        makeRuntimeDocument(
          `doc-many-${i}`,
          `notes/many-${i}.md`,
          `批量文档${i}`,
          "又一段词元讨论。\n",
        ),
      );
    }
    const capped = store.wakeup("c-token");
    expect(capped.suggestions.length).toBeLessThanOrEqual(10);

    // 未知概念 -> 404 语义（CheesesError NOT_FOUND）
    expect(() => store.wakeup("c-missing")).toThrowError(/未找到概念/);
  });
});

describe("core/sqlite-store M5 (sync_logs 流水 + SCHEMA_VERSION 自愈, contract 06 §五.7)", () => {
  it("appends sync logs, lists them started_at DESC, prunes to 200, and survives rebuildFromDisk", async () => {
    const { realDir } = makeVault();
    const store = trackedStore(realDir);
    await store.rebuildFromDisk();

    const bootLog = store.appendSyncLog({
      trigger: "boot",
      started_at: "2026-12-03T10:00:00.000Z",
      duration_ms: 12,
      status: "ok",
      summary: "启动全量校准完成",
    });
    expect(bootLog.id).toBeGreaterThan(0);
    store.appendSyncLog({
      trigger: "watcher",
      started_at: "2026-12-03T10:05:00.000Z",
      duration_ms: 5,
      status: "ok",
      summary: "自动同步 1 篇变动，新增待确认 1 项",
    });
    store.appendSyncLog({
      trigger: "manual_calibrate",
      started_at: "2026-12-03T09:55:00.000Z",
      duration_ms: 40,
      status: "error",
      summary: "手动校准失败：真身 YAML 损坏",
    });

    // started_at DESC（同刻按 id DESC 兜底）
    const logs = store.listRecentSyncLogs();
    expect(logs.map((l) => l.started_at)).toEqual([
      "2026-12-03T10:05:00.000Z",
      "2026-12-03T10:00:00.000Z",
      "2026-12-03T09:55:00.000Z",
    ]);
    expect(logs[0]?.trigger).toBe("watcher");
    expect(logs[2]?.status).toBe("error");
    expect(store.listRecentSyncLogs(1)).toHaveLength(1);

    // 正常 rebuildFromDisk 清空真身投影表但绝不丢同步流水（运行流水非真身投影）
    await store.rebuildFromDisk();
    expect(store.listRecentSyncLogs(50)).toHaveLength(3);

    // 修剪只保留最新 200 条
    for (let i = 0; i < 205; i++) {
      store.appendSyncLog({
        trigger: "blacklist_change",
        started_at: new Date(Date.UTC(2026, 10, 1, 0, 0, i)).toISOString(),
        duration_ms: 1,
        status: "ok",
        summary: `黑名单变更流水 ${i}`,
      });
    }
    const pruned = store.listRecentSyncLogs(1000);
    expect(pruned).toHaveLength(200);
    // 最新一条仍是 12-03 的 watcher 流水；最早一批 12-01 流水被裁剪
    expect(pruned[0]?.started_at).toBe("2026-12-03T10:05:00.000Z");
    expect(pruned.some((l) => l.summary === "黑名单变更流水 0")).toBe(false);
    expect(pruned.some((l) => l.summary === "黑名单变更流水 204")).toBe(true);
  });

  it("self-heals a hand-crafted SCHEMA_VERSION=1 legacy library by discarding and rebuilding to current version", async () => {
    const { realDir } = makeVault();
    fs.mkdirSync(path.join(realDir, "notes"), { recursive: true });
    const noteBody = "# v1 旧库笔记\n词元是分词的基本单位。\n";
    fs.writeFileSync(path.join(realDir, "notes/legacy.md"), noteBody, "utf8");

    // 手工伪造 v1 旧库文件：schema_version=1 + 旧投影残留（v1 从未有过 sync_logs）
    fs.mkdirSync(path.join(realDir, ".cheeses"), { recursive: true });
    const legacy = new Database(path.join(realDir, ".cheeses/index.sqlite"));
    legacy.exec("CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    legacy.prepare("INSERT INTO schema_meta (key, value) VALUES ('schema_version', '1')").run();
    legacy.exec("CREATE TABLE documents (id TEXT PRIMARY KEY)");
    legacy.prepare("INSERT INTO documents (id) VALUES ('stale-v1-doc')").run();
    legacy.close();

    // v1.0.0 引擎打开时健康检查发现版本失配 -> 整文件丢弃重建 -> 真身回填（0.2.5 -> 1.0.0 升级走自动重建）
    const store = trackedStore(realDir);
    const rebuilt = await store.rebuildFromDisk();
    expect(rebuilt.load_error).toBeNull();
    expect(SCHEMA_VERSION).toBe("2.1.0");
    const check = new Database(path.join(realDir, ".cheeses/index.sqlite"), { readonly: true });
    expect(
      (
        check.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get() as {
          value: string;
        }
      ).value,
    ).toBe("2.1.0");
    expect((check.prepare("SELECT COUNT(*) n FROM documents").get() as { n: number }).n).toBe(0);
    // v1 从未有 sync_logs，v2 建表后流水从零开始
    expect((check.prepare("SELECT COUNT(*) n FROM sync_logs").get() as { n: number }).n).toBe(0);
    check.close();
    store.appendSyncLog({
      trigger: "boot",
      started_at: "2026-12-03T10:00:00.000Z",
      duration_ms: 3,
      status: "ok",
      summary: "v1 旧库升级重建完成",
    });
    expect(store.listRecentSyncLogs()).toHaveLength(1);
  });

  it("projects blacklist documents as excluded_by_blacklist=1 outside fts_documents and restores them after un-blacklisting rebuild", async () => {
    const { realDir } = makeVault();
    fs.mkdirSync(path.join(realDir, "notes"), { recursive: true });
    fs.mkdirSync(path.join(realDir, "archive"), { recursive: true });
    fs.mkdirSync(path.join(realDir, "ontology"), { recursive: true });
    const liveBody = "# 活跃笔记\n频繁出现的普通词组飞艇。\n";
    const archivedBody = "# 归档旧笔记\n独一词组琥珀匣只应出现在黑名单外检索。\n";
    fs.writeFileSync(path.join(realDir, "notes/live.md"), liveBody, "utf8");
    fs.writeFileSync(path.join(realDir, "archive/old.md"), archivedBody, "utf8");

    const ontologyYaml = (withBlacklist: boolean) =>
      [
        'spec_version: "1.0"',
        "ontology_version: 1",
        "domains:",
        `  - id: "${DEFAULT_DOMAIN_ID}"`,
        '    name: "默认知识域"',
        '    description: "0.1 默认个人知识空间"',
        "    ai_accessible: false",
        "rules: []",
        "tags: []",
        "source_roots: []",
        ...(withBlacklist
          ? ["ignore_paths:", '  - source_root: "default"', '    path_prefix: "archive"']
          : ["ignore_paths: []"]),
        "relation_types:",
        '  - key: "BROADER"',
        '    display_name: "属于"',
        '  - key: "DEPENDS_ON"',
        '    display_name: "依赖"',
        '  - key: "PAIRS_WITH"',
        '    display_name: "配合使用"',
        '  - key: "CONTRASTS_WITH"',
        '    display_name: "对比"',
        '  - key: "RELATED_TO"',
        '    display_name: "一般相关"',
      ].join("\n");
    const sourcesYaml = (hashOf: (body: string) => string) =>
      [
        'spec_version: "1.0"',
        "documents:",
        '  - id: "doc-live-1"',
        '    relative_path: "notes/live.md"',
        '    title: "活跃笔记"',
        `    acknowledged_hash: ${hashOf(liveBody)}`,
        '    ingested_at: "2026-12-03T00:00:00.000Z"',
        '    acknowledged_at: "2026-12-03T00:00:00.000Z"',
        '  - id: "doc-arch-1"',
        '    relative_path: "archive/old.md"',
        '    title: "归档旧笔记"',
        `    acknowledged_hash: ${hashOf(archivedBody)}`,
        '    ingested_at: "2026-12-03T00:00:00.000Z"',
        '    acknowledged_at: "2026-12-03T00:00:00.000Z"',
      ].join("\n");

    // 1) 拉黑 archive/ 后全量投影：archive 文档 excluded_by_blacklist=1 且不入 fts_documents
    fs.writeFileSync(path.join(realDir, "ontology/ontology.yaml"), ontologyYaml(true), "utf8");
    fs.writeFileSync(
      path.join(realDir, "ontology/sources.yaml"),
      sourcesYaml((body) => sha256Hex(body)),
      "utf8",
    );
    const store = trackedStore(realDir);
    const rebuilt = await store.rebuildFromDisk();
    expect(rebuilt.load_error).toBeNull();
    expect(rebuilt.documents_count).toBe(2);

    const db = openRawDb(realDir);
    const archRow = db
      .prepare(
        "SELECT excluded_by_blacklist b, mount_status m, source_root r FROM documents WHERE id = 'doc-arch-1'",
      )
      .get() as { b: number; m: string; r: string };
    const liveRow = db
      .prepare("SELECT excluded_by_blacklist b FROM documents WHERE id = 'doc-live-1'")
      .get() as { b: number };
    const archFts = db
      .prepare("SELECT COUNT(*) n FROM fts_documents WHERE document_id = 'doc-arch-1'")
      .get() as { n: number };
    const liveFts = db
      .prepare("SELECT COUNT(*) n FROM fts_documents WHERE document_id = 'doc-live-1'")
      .get() as { n: number };
    db.close();
    expect(archRow).toEqual({ b: 1, m: "mounted", r: "default" });
    expect(liveRow.b).toBe(0);
    expect(archFts.n).toBe(0);
    expect(liveFts.n).toBe(1);

    // 黑名单正文绝不召回；白名单正文正常召回
    const blackHit = store.search({ q: "琥珀匣", limit: 20 });
    expect(blackHit.documents).toHaveLength(0);
    const liveHit = store.search({ q: "飞艇", limit: 20 });
    expect(liveHit.documents.map((d) => d.id)).toEqual(["doc-live-1"]);

    // 2) 移出黑名单（改 ontology.yaml 后 rebuild）：恢复 excluded_by_blacklist=0 并重新入 FTS
    fs.writeFileSync(path.join(realDir, "ontology/ontology.yaml"), ontologyYaml(false), "utf8");
    const rebuiltAgain = await store.rebuildFromDisk();
    expect(rebuiltAgain.load_error).toBeNull();
    const db2 = openRawDb(realDir);
    const restoredRow = db2
      .prepare("SELECT excluded_by_blacklist b FROM documents WHERE id = 'doc-arch-1'")
      .get() as { b: number };
    const restoredFts = db2
      .prepare("SELECT COUNT(*) n FROM fts_documents WHERE document_id = 'doc-arch-1'")
      .get() as { n: number };
    db2.close();
    expect(restoredRow.b).toBe(0);
    expect(restoredFts.n).toBe(1);
    const restoredHit = store.search({ q: "琥珀匣", limit: 20 });
    expect(restoredHit.documents.map((d) => d.id)).toEqual(["doc-arch-1"]);
    // 拉黑期间冻结保留的基线（acknowledged_hash）未丢失，恢复后仍为 synced
    const restoredDoc = store.getDocumentById("doc-arch-1");
    expect(restoredDoc?.document.status).toBe("synced");
  });

  it("flags needs_rebuild and auto-heals when reading corrupt sync_logs rows or broken FTS tables (ADR-041)", async () => {
    const { realDir } = makeVault();
    fs.mkdirSync(path.join(realDir, "notes"), { recursive: true });
    const noteBody = "# 坏行自愈\n大模型词元切分。\n";
    fs.writeFileSync(path.join(realDir, "notes/corrupt.md"), noteBody, "utf8");

    const store = trackedStore(realDir);
    await store.rebuildFromDisk();
    const command = new CommandService(realDir, store);
    await command.createConcept({
      name: "坏行自愈概念",
      summary: "验证读索引遇坏行自动标记并触发自愈重建",
      key_points: ["遇坏行不崩溃且自动重建"],
      aliases: [],
      tags: [],
      properties: {},
    });

    // 1) 向 sync_logs 注入一条非法坏行（非法 trigger + status）
    const tamper = new Database(path.join(realDir, ".cheeses/index.sqlite"));
    tamper
      .prepare(
        "INSERT INTO sync_logs (trigger, started_at, duration_ms, status, summary) VALUES ('broken_trigger', '2026-12-03T12:00:00Z', -5, 'corrupt', '坏行')",
      )
      .run();
    tamper.close();

    // 读 sync_logs 不崩溃、过滤坏行、立刻标记 needs_rebuild 并调度自愈重建
    const logsDuringCorrupt = store.listRecentSyncLogs();
    expect(logsDuringCorrupt).toEqual([]);
    expect(store.isRebuildRequired()).toBe(true);

    await store.waitForSelfHeal();
    expect(store.isRebuildRequired()).toBe(false);
    const dbAfterLogHeal = openRawDb(realDir);
    expect(
      (
        dbAfterLogHeal
          .prepare("SELECT value FROM schema_meta WHERE key = 'needs_rebuild'")
          .get() as { value: string }
      ).value,
    ).toBe("0");
    expect(
      (dbAfterLogHeal.prepare("SELECT COUNT(*) n FROM sync_logs").get() as { n: number }).n,
    ).toBe(0);
    dbAfterLogHeal.close();
    expect(store.search({ q: "坏行自愈概念", limit: 10 }).concepts).toHaveLength(1);

    // 2) 运行期破坏 fts_concepts 表 -> search() 不崩溃、标记并自动整库重建恢复命中
    const tamperFts = new Database(path.join(realDir, ".cheeses/index.sqlite"));
    tamperFts.exec("DROP TABLE fts_concepts");
    tamperFts.close();

    const duringFtsCorrupt = store.search({ q: "坏行自愈概念", limit: 10 });
    expect(duringFtsCorrupt.concepts).toEqual([]);
    expect(store.isRebuildRequired()).toBe(true);

    await store.waitForSelfHeal();
    expect(store.isRebuildRequired()).toBe(false);
    expect(store.search({ q: "坏行自愈概念", limit: 10 }).concepts).toHaveLength(1);

    // 3) 若磁盘落有 needs_rebuild='1' 标记后重启 -> existingIndexIsHealthy 判不健康并丢弃重建
    store.close();
    const markFlag = new Database(path.join(realDir, ".cheeses/index.sqlite"));
    markFlag.prepare("UPDATE schema_meta SET value = '1' WHERE key = 'needs_rebuild'").run();
    markFlag.close();

    const reopened = trackedStore(realDir);
    const rebuiltOnBoot = await reopened.rebuildFromDisk();
    expect(rebuiltOnBoot.load_error).toBeNull();
    expect(rebuiltOnBoot.concepts_count).toBe(1);
    const dbReopened = openRawDb(realDir);
    expect(
      (
        dbReopened.prepare("SELECT value FROM schema_meta WHERE key = 'needs_rebuild'").get() as {
          value: string;
        }
      ).value,
    ).toBe("0");
    dbReopened.close();
  });
});
