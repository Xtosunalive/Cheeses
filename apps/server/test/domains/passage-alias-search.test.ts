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

  it("expands Web search via saved concept aliases immediately without glossary duplication, while isolating MCP search_passages (#318)", async () => {
    const { app, services } = await (async () => {
      const vault = createTempVault("cheeses-v314-concept-alias-");
      tmpDirs.push(vault.realDir);
      const docPath = path.join(vault.realDir, "notes/k8s-ops.md");
      fs.mkdirSync(path.dirname(docPath), { recursive: true });
      fs.writeFileSync(docPath, "# 运维记录\n\n生产环境采用容器编排方案完成灰度发布。", "utf8");
      const created = createApp({
        libraryRealDir: vault.realDir,
        authMode: "disabled_local_only",
        watcherEnabled: false,
      });
      cleanups.push(() => {
        created.services.documentLinkIndex.clear();
        created.services.collab.close();
        if (
          "close" in created.services.store &&
          typeof created.services.store.close === "function"
        ) {
          created.services.store.close();
        }
      });
      await created.services.system.initializeOnBoot();
      return created;
    })();

    // 新建概念并仅在概念页保存 aliases（别名词典为空）
    const domainId = services.store.getOntology().domains[0]!.id;
    const createRes = await app.request("/api/concepts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "容器编排",
        summary: "容器调度与发布管理",
        key_points: ["用于集群调度与灰度发布"],
        domain_ids: [domainId],
      }),
    });
    expect(createRes.status).toBe(200);
    const createdConcept = (await createRes.json()) as {
      concept: { id: string; name: string; summary: string; key_points: string[] };
      file_sha256: string;
    };

    const patchRes = await app.request(`/api/concepts/${createdConcept.concept.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: createdConcept.concept.name,
        summary: createdConcept.concept.summary,
        key_points: createdConcept.concept.key_points,
        aliases: ["K8s"],
        expected_file_sha256: createdConcept.file_sha256,
      }),
    });
    expect(patchRes.status).toBe(200);

    // Web 原段搜索立即命中并标 matched_alias，无需在别名词典重复登记
    const passageHits = await searchPassages(app, "K8s");
    expect(passageHits.map((i) => i.relative_path)).toEqual(["notes/k8s-ops.md"]);
    expect(passageHits[0]?.matched_alias).toBe("容器编排");

    // Web 全局搜索与文档分页搜索同步命中
    const globalRes = await app.request(`/api/search?q=${encodeURIComponent("K8s")}`);
    expect(globalRes.status).toBe(200);
    const globalBody = (await globalRes.json()) as {
      documents: Array<{ relative_path: string }>;
    };
    expect(globalBody.documents.map((d) => d.relative_path)).toContain("notes/k8s-ops.md");

    const docPageRes = await app.request(
      `/api/search?q=${encodeURIComponent("K8s")}&scope=documents`,
    );
    expect(docPageRes.status).toBe(200);
    const docPageBody = (await docPageRes.json()) as {
      documents: Array<{ relative_path: string }>;
    };
    expect(docPageBody.documents.map((d) => d.relative_path)).toContain("notes/k8s-ops.md");

    // MCP 侧显式传 includeConceptAliases: false，不通过概念别名造成侧信道命中
    const mcpIsolated = await services.passageRetrieval.search(
      { q: "K8s", limit: 10, tutorial_mode: false },
      undefined,
      { includeConceptAliases: false },
    );
    expect(mcpIsolated.items).toEqual([]);
  });

  it("never mislabels unrelated passages with matched_alias under Latin relaxed OR and supports snake_case + shared-word English aliases (#336)", async () => {
    const { app } = await setupApp({
      "notes/weekly-only.md": "本周产品周报总结：完成需求评审。",
      "notes/ai-weekly.md": "AI 周报总结：完成检索优化。",
      "notes/washing.md": "Fixed the washing machine today.",
      "notes/ielts.md": "English learning notes for IELTS.",
      "notes/ml-guide.md": "Practical Machine Learning guide for beginners.",
      "notes/mcp-snake.md": "Call mcp_search_memory tool to retrieve evidence.",
      "notes/stampede.md": "Cache Stampede mitigation with single-flight lock.",
    });
    await addAlias(app, "人工智能", ["AI"]);
    await addAlias(app, "机器学习", ["Machine Learning"]);
    await addAlias(app, "只读记忆检索", ["mcp search memory"]);
    await addAlias(app, "Cache Avalanche", ["Cache Stampede"]);

    // 1) 纯中文多词 + 英文单词别名：未命中 AI 的纯周报绝不入列或被错标 matched_alias
    const cnAiWeekly = await searchPassages(app, "人工智能 周报");
    expect(cnAiWeekly.map((i) => i.relative_path)).toEqual(["notes/ai-weekly.md"]);
    expect(cnAiWeekly[0]?.matched_alias).toBe("AI");

    // 2) 双词英文别名：仅命中单个词 washing machine / English learning 绝不入列或被错标
    const mlHits = await searchPassages(app, "机器学习");
    expect(mlHits.map((i) => i.relative_path)).toEqual(["notes/ml-guide.md"]);
    expect(mlHits[0]?.matched_alias).toBe("Machine Learning");

    // 3) 英文多词别名命中 snake_case 正文，以及反向 snake_case 别名命中空格/连字符正文均不误杀
    const snakeAliasHits = await searchPassages(app, "只读记忆检索");
    expect(snakeAliasHits.map((i) => i.relative_path)).toEqual(["notes/mcp-snake.md"]);
    expect(snakeAliasHits[0]?.matched_alias).toBe("mcp search memory");

    const { app: revApp } = await setupApp({
      "notes/space-text.md": "Call mcp search memory tool to retrieve evidence.",
      "notes/hyphen-text.md": "Call mcp-search-memory tool to retrieve evidence.",
    });
    await addAlias(revApp, "只读记忆检索", ["mcp_search_memory"]);
    const revSnakeAliasHits = await searchPassages(revApp, "只读记忆检索");
    expect(revSnakeAliasHits.map((i) => i.relative_path).sort()).toEqual([
      "notes/hyphen-text.md",
      "notes/space-text.md",
    ]);
    expect(revSnakeAliasHits.every((i) => i.matched_alias === "mcp_search_memory")).toBe(true);

    // 4) 共享词双词英文别名优先走别名严格命中而非被原词宽松命中抢占
    const stampedeRes = await app.request(
      `/api/passages/search?q=${encodeURIComponent("Cache Avalanche")}`,
    );
    expect(stampedeRes.status).toBe(200);
    const stampedeItems = (
      (await stampedeRes.json()) as {
        items: Array<{ relative_path: string; matched_alias?: string; match_mode?: string }>;
      }
    ).items;
    expect(stampedeItems.map((i) => i.relative_path)).toEqual(["notes/stampede.md"]);
    expect(stampedeItems[0]?.matched_alias).toBe("Cache Stampede");
    expect(stampedeItems[0]?.match_mode).toBe("same_passage");
  });
});
