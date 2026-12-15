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
});
