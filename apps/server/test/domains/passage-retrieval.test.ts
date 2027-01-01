import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { CommandService } from "../../src/core/command.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";
import { RemarkWikilinkDiscoverer } from "../../src/domains/discovery/index.js";
import { scanLibraryCore } from "../../src/domains/documents/scan.js";
import { PassageRetrievalService } from "../../src/domains/passages/index.js";

describe("M35 domains/passages/retrieval", () => {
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

  async function setupVault(files: Record<string, string>) {
    const vault = createTempVault("cheeses-retrieval-");
    tmpDirs.push(vault.realDir);
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(vault.realDir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, "utf8");
    }
    const store = new SqliteFtsReadModelStore(vault.realDir);
    openStores.push(store);
    const command = new CommandService(vault.realDir, store);
    await scanLibraryCore(vault.realDir, store, command, new RemarkWikilinkDiscoverer());
    return store;
  }

  it("isolates exact code/version P18 vs P180 and 1.12.5 vs 1.12.50", async () => {
    const store = await setupVault({
      "notes/p18.md": "# 故障 P18\n\n错误码 P18 出现在版本 1.12.5。",
      "notes/p180.md": "# 故障 P180\n\n错误码 P180 出现在版本 1.12.50。",
    });
    const service = new PassageRetrievalService(store, () => "lib-1");

    const resP18 = await service.search({ q: "P18", limit: 20, tutorial_mode: false });
    expect(resP18.items.map((i) => i.relative_path)).toEqual(["notes/p18.md"]);

    const resVer = await service.search({ q: "1.12.5", limit: 20, tutorial_mode: false });
    expect(resVer.items.map((i) => i.relative_path)).toEqual(["notes/p18.md"]);
  });

  it("checks hyphenated codes and dotted versions against their complete original spelling", async () => {
    const store = await setupVault({
      "notes/target.md": "处理 HX-09，光盒 3.8.",
      "notes/near.md": "HX-090、AC-HX-09、HX-09-B、HX 09。光盒 3.80、3.8.1、3-8、v3.8。",
      "notes/other.md": "HX-09 更新后使用 v3.8。",
    });
    const service = new PassageRetrievalService(store);
    const find = (q: string) => service.search({ q, limit: 20, tutorial_mode: false });
    const exact = await find("ＨＸ-０９");
    expect(exact.items.map((item) => item.relative_path)).toEqual([
      "notes/other.md",
      "notes/target.md",
    ]);
    expect(exact.items[0]?.anchors.codes).toEqual(["hx-09"]);
    expect((await find("处理HX-09")).total).toBe(1);
    for (const q of ["3.8", "光盒 3.8", "光盒3.8"]) {
      const version = await find(q);
      expect(version.items.map((item) => item.relative_path)).toEqual(["notes/target.md"]);
      expect(version.items[0]?.anchors.versions).toEqual([]);
    }
    expect((await find("v3.8")).total).toBe(2);
    expect((await find("HX-09 3.80")).total).toBe(0);
  });

  it("normalizes ordinary fullwidth words and excludes hyphenated format anchors", async () => {
    const store = await setupVault({ "notes/format.md": "ＡＢＣ UTF-8 SHA-256 MP-4 HX-09" });
    const service = new PassageRetrievalService(store);
    for (const q of ["ＡＢＣ", "abc"]) {
      const result = await service.search({ q, limit: 10, tutorial_mode: false });
      expect(result.items[0]?.anchors.codes).toEqual(["hx-09"]);
    }
  });

  it("pages all eligible hits including relaxed matches beyond 200 and filters before counting", async () => {
    const paragraphs = Array.from({ length: 540 }, (_, i) => `归还 核对 第${i}项`);
    const store = await setupVault({
      "notes/a.md": paragraphs.join("\n\n"),
      "notes/b.md":
        "---\nproject: West\ndate: 2026-01-01\n---\n归还 核对 额外说明。\n\n归还 另一次。",
    });
    const service = new PassageRetrievalService(store);
    const query = { q: "归还 核对", limit: 20, tutorial_mode: false };
    const selected = await service.search({ ...query, project_scope: "West" });
    expect(selected.total).toBe(2);
    const ids = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 28; page++) {
      const result = await service.search({ ...query, cursor });
      expect(result.total).toBe(542);
      if (page === 0) expect(result.items[0]?.relative_path).toBe("notes/b.md");
      for (const item of result.items) ids.add(item.passage_id);
      expect(result.next_cursor === null).toBe(page === 27);
      cursor = result.next_cursor ?? undefined;
    }
    expect(ids.size).toBe(542);
  });

  it("applies D4 ranking (practice/callout over blockquote by default, tutorial mode reverses) and date ordering", async () => {
    const store = await setupVault({
      "notes/quote.md": "---\ndate: 2026-12-01\n---\n> 缓存雪崩经典教材定义摘录。",
      "notes/callout.md":
        "---\ndate: 2026-10-01\n---\n> [!tip] 缓存雪崩实战建议\n> 使用随机过期时间。",
      "notes/nodate.md": "缓存雪崩无日期补充笔记。",
    });
    const service = new PassageRetrievalService(store, () => "lib-1");

    const defaultRes = await service.search({ q: "缓存雪崩", limit: 20, tutorial_mode: false });
    expect(defaultRes.items[0]?.relative_path).toBe("notes/callout.md");
    expect(defaultRes.items[defaultRes.items.length - 1]?.relative_path).toBe("notes/quote.md");

    const tutRes = await service.search({ q: "缓存雪崩", limit: 20, tutorial_mode: true });
    expect(tutRes.items[0]?.relative_path).toBe("notes/quote.md");

    // 显式教程词自动触发教程优先
    const keywordTutRes = await service.search({
      q: "缓存雪崩 教程",
      limit: 20,
      tutorial_mode: false,
    });
    expect(keywordTutRes.items[0]?.relative_path).toBe("notes/quote.md");

    const practiceOnly = defaultRes.items.filter((i) => i.passage_kind !== "blockquote");
    expect(practiceOnly[0]?.event_date).toBe("2026-10-01");
    expect(practiceOnly[1]?.event_date).toBeNull();
  });

  it("distinguishes same_passage vs scattered match_mode", async () => {
    const store = await setupVault({
      "notes/same.md": "# 缓存\n\n缓存过期增加随机抖动，避免雪崩。",
      "notes/partial.md": "# 缓存\n\n缓存集群采用主从双写架构。",
    });
    const service = new PassageRetrievalService(store, () => "lib-1");

    const res = await service.search({ q: "缓存 抖动", limit: 20, tutorial_mode: false });
    const same = res.items.find((i) => i.relative_path === "notes/same.md");
    const partial = res.items.find((i) => i.relative_path === "notes/partial.md");
    expect(same?.match_mode).toBe("same_passage");
    expect(partial?.match_mode).toBe("scattered");
  });

  it("supports project_scope filtering, cursor invalidation on library switch, and context lookup", async () => {
    const store = await setupVault({
      "notes/proj-a.md":
        "---\nproject: Alpha\n---\n第一段前置背景。\n\n核心目标段落缓存击穿。\n\n第三段后续验证。",
      "notes/proj-b.md": "---\nproject: Beta\n---\n其他项目缓存击穿记录。",
    });
    let activeLib = "lib-a";
    const service = new PassageRetrievalService(store, () => activeLib);

    const filtered = await service.search({
      q: "缓存击穿",
      limit: 1,
      tutorial_mode: false,
      project_scope: "Alpha",
    });
    expect(filtered.total).toBe(1);
    expect(filtered.items[0]?.relative_path).toBe("notes/proj-a.md");

    const ctx = service.getContext(filtered.items[0]!.passage_id, 1, 1);
    expect(ctx?.before.length).toBe(1);
    expect(ctx?.after.length).toBe(1);

    const page1 = await service.search({ q: "缓存击穿", limit: 1, tutorial_mode: false });
    expect(page1.next_cursor).toBeTruthy();
    const switched = await service.search(
      { q: "缓存击穿", limit: 1, cursor: page1.next_cursor!, tutorial_mode: false },
      { user_id: "other", system_role: "owner" },
    );
    expect(switched.cursor_invalidated).toBe(true);
    activeLib = "lib-b";
    const page2 = await service.search({
      q: "缓存击穿",
      limit: 1,
      cursor: page1.next_cursor!,
      tutorial_mode: false,
    });
    expect(page2.cursor_invalidated).toBe(true);
    expect(page2.items).toHaveLength(0);
  });

  it("paginates deterministically without duplicates or skipped items when strict and relaxed hits mix (EC-25)", async () => {
    const files: Record<string, string> = {};
    for (let i = 1; i <= 25; i++) {
      files[`notes/strict-${String(i).padStart(2, "0")}.md`] =
        `严格命中记录 ${i}：缓存、雪崩的拆词。`;
    }
    for (let i = 1; i <= 5; i++) {
      files[`notes/relaxed-${i}.md`] = `放宽命中记录 ${i}：缓存和存雪的问题。`;
    }
    const store = await setupVault(files);
    const service = new PassageRetrievalService(store, () => "lib-ec25");

    const p1 = await service.search({ q: "缓存雪崩", limit: 20, tutorial_mode: false });
    expect(p1.items).toHaveLength(20);
    expect(p1.total).toBe(30);
    expect(p1.next_cursor).toBeTruthy();
    expect(p1.items.some((item) => item.relative_path.startsWith("notes/relaxed-"))).toBe(true);

    const p2 = await service.search({
      q: "缓存雪崩",
      limit: 20,
      cursor: p1.next_cursor!,
      tutorial_mode: false,
    });
    expect(p2.total).toBe(30);
    expect(p2.items).toHaveLength(10);
    expect(p2.next_cursor).toBeNull();

    const allIds = [...p1.items, ...p2.items].map((item) => item.passage_id);
    expect(new Set(allIds).size).toBe(30);
  });

  it("recalls English natural-language questions via stopword stripping and relaxed OR without Embedding (#336)", async () => {
    const store = await setupVault({
      "notes/session-1.md":
        "# Session 1\n\nCaroline attended the LGBTQ support group on May 7 and felt welcomed.",
      "notes/session-2.md": "# Session 2\n\nCaroline will go to the LGBTQ support group again.",
      "notes/session-noise.md": "# Session 3\n\nCaroline cooked pasta for dinner.",
      "notes/mixed.md": "# Ops\n\nKafka consumer lag caused 消费积压 during deployment.",
    });
    const service = new PassageRetrievalService(store, () => "lib-336");

    // 英文自然语言长问句：完整命中段（same_passage）排在首位，宽松命中保留，1 词噪声过滤
    const enRes = await service.search({
      q: "When did Caroline go to the LGBTQ support group?",
      limit: 10,
      tutorial_mode: false,
    });
    expect(enRes.items.map((item) => item.relative_path)).toEqual([
      "notes/session-2.md",
      "notes/session-1.md",
    ]);
    expect(enRes.items[0]?.match_mode).toBe("same_passage");
    expect(enRes.items[1]?.match_mode).toBe("scattered");

    // 仅部分实词命中的英文长问句（原文用 attended 而非 go）也能通过宽松 OR 召回
    const attendedOnly = await service.search({
      q: "Where did Caroline visit the LGBTQ support group?",
      limit: 10,
      tutorial_mode: false,
    });
    expect(attendedOnly.items.map((item) => item.relative_path)).toContain("notes/session-1.md");
    expect(attendedOnly.items.map((item) => item.relative_path)).not.toContain(
      "notes/session-noise.md",
    );

    // 中英混合自然语言问句同样召回
    const mixedRes = await service.search({
      q: "What caused Kafka 消费积压?",
      limit: 10,
      tutorial_mode: false,
    });
    expect(mixedRes.items.map((item) => item.relative_path)).toEqual(["notes/mixed.md"]);
  });

  it("enforces short-word boundary in strict FTS, handles snake_case like unicode61, and drops negation stems (#336)", async () => {
    const store = await setupVault({
      "notes/ai.md": "AI tools help summarize notes.",
      "notes/air.md": "Fresh air in the morning makes our aim clear.",
      "notes/c-lang.md": "Learn C programming fundamentals.",
      "notes/caroline.md": "Caroline did not go to the party last night.",
      "notes/snake.md": "Store content_hash in sqlite and set max_retry in config.",
    });
    const service = new PassageRetrievalService(store, () => "lib-336-edge");

    // 1-2 字符拉丁末词不加 *：What is AI? / What is C? 绝不误命中 air/aim/Caroline
    const aiRes = await service.search({ q: "What is AI?", limit: 10, tutorial_mode: false });
    expect(aiRes.items.map((i) => i.relative_path)).toEqual(["notes/ai.md"]);

    const cRes = await service.search({ q: "What is C?", limit: 10, tutorial_mode: false });
    expect(cRes.items.map((i) => i.relative_path)).toEqual(["notes/c-lang.md"]);

    // snake_case 标识符按 unicode61 边界正常命中且保持 same_passage
    const hashRes = await service.search({
      q: "What is content hash?",
      limit: 10,
      tutorial_mode: false,
    });
    expect(hashRes.items.map((i) => i.relative_path)).toEqual(["notes/snake.md"]);
    expect(hashRes.items[0]?.match_mode).toBe("same_passage");

    const retryRes = await service.search({
      q: "How to configure retry?",
      limit: 10,
      tutorial_mode: false,
    });
    expect(retryRes.items.map((i) => i.relative_path)).toEqual(["notes/snake.md"]);

    // 反向 snake_case 查询命中连字符/空格正文同样不被误滤
    const hyphenStore = await setupVault({
      "notes/hyphen.md": "Set max-retry in config and store content hash in sqlite.",
    });
    const hyphenSvc = new PassageRetrievalService(hyphenStore, () => "lib-336-hyphen");
    const revRetryRes = await hyphenSvc.search({
      q: "How to configure max_retry?",
      limit: 10,
      tutorial_mode: false,
    });
    expect(revRetryRes.items.map((i) => i.relative_path)).toEqual(["notes/hyphen.md"]);
    const revHashRes = await hyphenSvc.search({
      q: "What is content_hash?",
      limit: 10,
      tutorial_mode: false,
    });
    expect(revHashRes.items.map((i) => i.relative_path)).toEqual(["notes/hyphen.md"]);
    expect(revHashRes.items[0]?.match_mode).toBe("same_passage");

    // 否定缩写残根 didn't 不阻断 strict 命中
    const negRes = await service.search({
      q: "Why didn't Caroline go to the party?",
      limit: 10,
      tutorial_mode: false,
    });
    expect(negRes.items.map((i) => i.relative_path)).toEqual(["notes/caroline.md"]);
    expect(negRes.items[0]?.match_mode).toBe("same_passage");
  });
});
