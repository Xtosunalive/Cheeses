import fs from "node:fs";
import path from "node:path";
import type { AuthContext } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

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
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function ownerAuth(): AuthContext {
  return {
    kind: "user",
    account_id: "acc-owner",
    user_id: "u-owner",
    system_role: "owner",
    steward_domain_ids: [],
  };
}

async function setupApp(files: Record<string, string>) {
  const vault = createTempVault("cheeses-v36-followups-");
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
    services.passageLinksStore.dispose();
    services.collab.close();
    if ("close" in services.store && typeof services.store.close === "function") {
      services.store.close();
    }
  });
  await services.system.initializeOnBoot();
  return { app, services, vault };
}

describe("domains/passages/followups-service (R22 / AC-R21-02)", () => {
  it("aggregates cross-doc followups by anchor with project isolation, readability gate, and date sorting", async () => {
    const { app, services } = await setupApp({
      "notes/redis-old.md": [
        "---",
        "date: 2026-04-12",
        "project: 结算服务",
        "---",
        "升级后 Redis 内存升高，初判是碎片问题，准备安排重启，编号 R72。",
        "",
        "同篇另一段也提到 R72，但不应作为跨篇后续候选。",
      ].join("\n"),
      "notes/redis-fix.md": [
        "---",
        "date: 2026-06-10",
        "project: 结算服务",
        "---",
        "R72 复查：撤回四月的碎片判断，实际是过期时间漏配。",
      ].join("\n"),
      "notes/redis-undated.md": "R72 无日期补充记录。",
      "notes/redis-other-proj.md": [
        "---",
        "date: 2026-07-01",
        "project: 订单服务",
        "---",
        "R72 订单服务同名编号，跨项目硬隔离不应出现。",
      ].join("\n"),
      "excluded/secret.md": [
        "---",
        "date: 2026-08-01",
        "project: 结算服务",
        "---",
        "R72 排除目录中的敏感记录。",
      ].join("\n"),
    });

    const ignoreRes = await app.request("/api/settings/ignore-paths", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path_prefix: "excluded" }),
    });
    expect(ignoreRes.status).toBe(200);
    await services.documents.runSyncedScan("manual_calibrate");

    const searchRes = await app.request(
      `/api/passages/search?q=${encodeURIComponent("升级后 Redis 内存升高")}`,
    );
    expect(searchRes.status).toBe(200);
    const searchBody = (await searchRes.json()) as {
      items: Array<{ passage_id: string; followup_count?: number }>;
    };
    expect(searchBody.items).toHaveLength(1);
    const basePassage = searchBody.items[0]!;
    expect(basePassage.followup_count).toBe(2);

    const followupsRes = await app.request(
      `/api/passages/${encodeURIComponent(basePassage.passage_id)}/followups`,
    );
    expect(followupsRes.status).toBe(200);
    const followupsBody = (await followupsRes.json()) as {
      total: number;
      items: Array<{
        passage: { relative_path: string; event_date: string | null };
        matched_anchors: Array<{ kind: string; value: string }>;
        linked: unknown;
      }>;
    };

    expect(followupsBody.total).toBe(2);
    expect(followupsBody.items.map((i) => i.passage.relative_path)).toEqual([
      "notes/redis-fix.md",
      "notes/redis-undated.md",
    ]);
    expect(followupsBody.items[0]?.passage.event_date).toBe("2026-06-10");
    expect(followupsBody.items[1]?.passage.event_date).toBeNull();
    expect(followupsBody.items[0]?.matched_anchors).toContainEqual({ kind: "code", value: "r72" });
    expect(followupsBody.items[0]?.linked).toBeNull();
  });

  it("ranks blockquote with active link alongside practice tier above unlinked blockquote (AC-R21-02)", async () => {
    const { app, services } = await setupApp({
      "notes/quote-linked.md": "> 锚点Q1 引语记录一，随后被证实有效。",
      "notes/quote-plain.md": "> 锚点Q1 引语记录二，普通引用无关联。",
      "notes/followup-doc.md": "锚点Q1 后续实证记录。",
    });

    const docs = [...services.store.documentsById.values()];
    const linkedDoc = docs.find((d) => d.document.relative_path === "notes/quote-linked.md")!;
    const followupDoc = docs.find((d) => d.document.relative_path === "notes/followup-doc.md")!;

    await services.passageLinks.createLink(
      {
        relation_type: "followup",
        source: {
          document_id: linkedDoc.document.id,
          relative_path: linkedDoc.document.relative_path,
          block_id: null,
          selector: { exact: "锚点Q1 引语记录一，随后被证实有效。", prefix: "", suffix: "" },
          last_start_line: 1,
          last_end_line: 1,
        },
        target: {
          document_id: followupDoc.document.id,
          relative_path: followupDoc.document.relative_path,
          block_id: null,
          selector: { exact: "锚点Q1 后续实证记录。", prefix: "", suffix: "" },
          last_start_line: 1,
          last_end_line: 1,
        },
      },
      ownerAuth(),
    );

    const res = await app.request(`/api/passages/search?q=${encodeURIComponent("锚点Q1")}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: Array<{ relative_path: string }>;
    };
    const idxLinked = body.items.findIndex((i) => i.relative_path === "notes/quote-linked.md");
    const idxPlain = body.items.findIndex((i) => i.relative_path === "notes/quote-plain.md");
    expect(idxLinked).toBeGreaterThanOrEqual(0);
    expect(idxPlain).toBeGreaterThan(idxLinked);
  });

  it("expands search and passage retrieval bidirectionally via ontology alias_glossary", async () => {
    const { app } = await setupApp({
      "notes/prompt-guide.md":
        "---\ndate: 2026-06-10\n---\n# Prompt Engineering\n\nWrite clear prompt templates for LLM tasks.",
      "notes/cn-prompt.md":
        "---\ndate: 2026-04-01\n---\n# 提示词实践\n\n编写清晰的提示词模板可以显著提升输出稳定性。",
      "notes/p18-prompt.md": "编号 P18：排查 prompt 模板变量未替换问题。",
    });

    const addAliasRes = await app.request("/api/ontology/alias-glossary", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        canonical: "提示词",
        aliases: ["prompt"],
      }),
    });
    expect(addAliasRes.status).toBe(200);

    // 口径 B：同 D4 下原词直接命中（即使日期更早）优先于别名扩展命中
    const passagesCn = await app.request(`/api/passages/search?q=${encodeURIComponent("提示词")}`);
    expect(passagesCn.status).toBe(200);
    const passagesCnBody = (await passagesCn.json()) as {
      items: Array<{ relative_path: string }>;
    };
    const cnPaths = passagesCnBody.items.map((i) => i.relative_path);
    expect(cnPaths).toContain("notes/prompt-guide.md");
    expect(cnPaths).toContain("notes/cn-prompt.md");
    expect(cnPaths.indexOf("notes/cn-prompt.md")).toBeLessThan(
      cnPaths.indexOf("notes/prompt-guide.md"),
    );

    // 多词 + 精确编号查询不丢弃约束：搜 "P18 提示词" 只命中含 P18 的 prompt 段落，不混入无 P18 段落
    const exactAliasRes = await app.request(
      `/api/passages/search?q=${encodeURIComponent("P18 提示词")}`,
    );
    expect(exactAliasRes.status).toBe(200);
    const exactAliasBody = (await exactAliasRes.json()) as {
      items: Array<{ relative_path: string }>;
    };
    expect(exactAliasBody.items.map((i) => i.relative_path)).toEqual(["notes/p18-prompt.md"]);

    const searchCn = await app.request(`/api/search?q=${encodeURIComponent("提示词")}`);
    expect(searchCn.status).toBe(200);
    const searchCnBody = (await searchCn.json()) as {
      documents: Array<{ relative_path: string }>;
    };
    expect(searchCnBody.documents.map((d) => d.relative_path)).toContain("notes/prompt-guide.md");

    const passagesEn = await app.request("/api/passages/search?q=prompt");
    expect(passagesEn.status).toBe(200);
    const passagesEnBody = (await passagesEn.json()) as {
      items: Array<{ relative_path: string }>;
    };
    expect(passagesEnBody.items.map((i) => i.relative_path)).toContain("notes/cn-prompt.md");
  });
});
