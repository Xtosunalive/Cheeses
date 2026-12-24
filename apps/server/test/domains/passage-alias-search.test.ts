import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir, createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { rmSyncWithRetry } from "../../src/core/fs-retry.js";

const tmpDirs: string[] = [];
const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    try {
      cleanups.pop()?.();
    } catch {
      // ignore cleanup error
    }
  }
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) {
      closeSqliteHandlesInDir(dir);
      rmSyncWithRetry(dir, { recursive: true, force: true });
    }
  }
});

async function setupApp(files: Record<string, string>) {
  const vault = createTempVault("cheeses-v36-alias-search-");
  tmpDirs.push(vault.realDir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(vault.realDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  const { app, services } = createApp({
    libraryRealDir: vault.realDir,
    authMode: "disabled_local_only",
    watcherEnabled: false,
  });
  cleanups.push(() => {
    services.documentLinkIndex.clear();
    services.collab.close();
    if ("close" in services.store && typeof services.store.close === "function") {
      services.store.close();
    }
  });
  await services.system.initializeOnBoot();
  return { app };
}

type PassageItem = { relative_path: string; matched_alias?: string };

async function addAlias(
  app: Awaited<ReturnType<typeof setupApp>>["app"],
  canonical: string,
  aliases: string[],
) {
  const res = await app.request("/api/ontology/alias-glossary", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ canonical, aliases }),
  });
  expect(res.status).toBe(200);
}

async function searchPassages(
  app: Awaited<ReturnType<typeof setupApp>>["app"],
  q: string,
): Promise<PassageItem[]> {
  const res = await app.request(`/api/passages/search?q=${encodeURIComponent(q)}`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { items: PassageItem[] }).items;
}

describe("别名词典参与检索（ADR-113 / AC-R21-01 / AC-R21-02）", () => {
  it("expands passage and global search bidirectionally, ranks direct hits first, and marks alias hits", async () => {
    const { app } = await setupApp({
      "notes/prompt-guide.md":
        "---\ndate: 2026-06-10\n---\n# Prompt Engineering\n\nWrite clear prompt templates for LLM tasks.",
      "notes/cn-prompt.md":
        "---\ndate: 2026-04-01\n---\n# 提示词实践\n\n编写清晰的提示词模板可以显著提升输出稳定性。",
      "notes/p18-prompt.md": "编号 P18：排查 prompt 模板变量未替换问题。",
    });
    await addAlias(app, "提示词", ["prompt"]);

    // 同 D4 档内原词直接命中（即使日期更早）先于别名扩展命中；别名命中带 matched_alias
    const cn = await searchPassages(app, "提示词");
    const cnPaths = cn.map((i) => i.relative_path);
    expect(cnPaths.indexOf("notes/cn-prompt.md")).toBeGreaterThanOrEqual(0);
    expect(cnPaths.indexOf("notes/cn-prompt.md")).toBeLessThan(
      cnPaths.indexOf("notes/prompt-guide.md"),
    );
    expect(cn.find((i) => i.relative_path === "notes/cn-prompt.md")?.matched_alias).toBeUndefined();
    expect(cn.find((i) => i.relative_path === "notes/prompt-guide.md")?.matched_alias).toBe(
      "prompt",
    );

    const en = await searchPassages(app, "prompt");
    expect(en.find((i) => i.relative_path === "notes/cn-prompt.md")?.matched_alias).toBe("提示词");
    expect(en[0]?.matched_alias).toBeUndefined();

    // 多词 + 精确编号不丢约束
    const exact = await searchPassages(app, "P18 提示词");
    expect(exact.map((i) => i.relative_path)).toEqual(["notes/p18-prompt.md"]);

    const searchRes = await app.request(`/api/search?q=${encodeURIComponent("提示词")}`);
    expect(searchRes.status).toBe(200);
    const searchBody = (await searchRes.json()) as { documents: Array<{ relative_path: string }> };
    expect(searchBody.documents.map((d) => d.relative_path)).toContain("notes/prompt-guide.md");
  });

  it("keeps the complete code when a glossary entry matches its prefix", async () => {
    const { app } = await setupApp({
      "notes/code.md": "工单 HX-09",
      "notes/noise.md": "盒芯-090",
    });
    await addAlias(app, "盒芯", ["HX"]);
    const rows = await searchPassages(app, "HX-09");
    expect(rows.map((row) => row.relative_path)).toEqual(["notes/code.md"]);
  });

  it("does not trigger short ASCII aliases inside other words", async () => {
    const { app } = await setupApp({
      "notes/email.md": "Send the weekly email digest every Monday.",
      "notes/ai-cn.md": "人工智能助手负责整理周报。",
    });
    await addAlias(app, "人工智能", ["AI"]);

    const email = await searchPassages(app, "email");
    expect(email.map((i) => i.relative_path)).toEqual(["notes/email.md"]);
    expect(email[0]?.matched_alias).toBeUndefined();

    const ai = await searchPassages(app, "AI");
    expect(ai.find((i) => i.relative_path === "notes/ai-cn.md")?.matched_alias).toBe("人工智能");
  });

  it("leaves retrieval unchanged when the glossary is empty", async () => {
    const { app } = await setupApp({
      "notes/prompt-guide.md": "Write clear prompt templates for LLM tasks.",
    });
    expect(await searchPassages(app, "提示词")).toEqual([]);
  });

  it("does not silently drop alias hits when canonical and alias share Chinese bigrams", async () => {
    const { app } = await setupApp({
      "notes/order-delay.md": "支付回调慢导致订单延时，需要检查上游网关队列。",
      "notes/cache-collapse.md": "热点 key 同时过期触发缓存崩塌，引发数据库打满。",
    });
    await addAlias(app, "订单超时", ["订单延时"]);
    await addAlias(app, "缓存雪崩", ["缓存崩塌"]);

    const orderHits = await searchPassages(app, "订单超时");
    expect(orderHits.map((i) => i.relative_path)).toEqual(["notes/order-delay.md"]);
    expect(orderHits[0]?.matched_alias).toBe("订单延时");

    const cacheHits = await searchPassages(app, "缓存雪崩");
    expect(cacheHits.map((i) => i.relative_path)).toEqual(["notes/cache-collapse.md"]);
    expect(cacheHits[0]?.matched_alias).toBe("缓存崩塌");
  });
});
