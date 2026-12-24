import fs from "node:fs";
import path from "node:path";
import type { AuthContext } from "@cheeses/shared";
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
    services.documentLinkIndex.clear();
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
  });

  it("keeps practice passages ranked above blockquote passages without manual link promotion (D22)", async () => {
    const { app } = await setupApp({
      "notes/quote-plain.md": "> 锚点Q1 引语记录，普通教程摘录。",
      "notes/practice-doc.md": "锚点Q1 本人实践记录。",
    });

    const res = await app.request(`/api/passages/search?q=${encodeURIComponent("锚点Q1")}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: Array<{ relative_path: string }>;
    };
    const idxPractice = body.items.findIndex((i) => i.relative_path === "notes/practice-doc.md");
    const idxQuote = body.items.findIndex((i) => i.relative_path === "notes/quote-plain.md");
    expect(idxPractice).toBeGreaterThanOrEqual(0);
    expect(idxQuote).toBeGreaterThan(idxPractice);
  });
});
