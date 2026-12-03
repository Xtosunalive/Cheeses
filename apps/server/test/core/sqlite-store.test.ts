import fs from "node:fs";
import path from "node:path";
import { DEFAULT_DOMAIN_ID, type SourceDocument, normalizeTerm } from "@cheeses/shared";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { CommandService } from "../../src/core/command.js";
import { parseConceptFile, serializeConceptMarkdown } from "../../src/core/loader-concepts.js";
import type { RuntimeConcept, RuntimeDocument } from "../../src/core/read-model.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * M4 contract 06 §五 gates: startup self-heal (3 corruption states), write-through
 * consistency, ⌘K search (CJK substring / property / alias / body / limit / invariants),
 * and FTS5 reverse wakeup exclusion rules. All indexes run isolated under os.tmpdir().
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
    ).toBe("1");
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
