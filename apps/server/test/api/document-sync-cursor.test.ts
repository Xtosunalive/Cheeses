import fs from "node:fs";
import path from "node:path";
import { API_PATHS, ChangesSinceResponseSchema } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

async function getLatestCursor(app: ReturnType<typeof createApp>["app"]): Promise<number> {
  const res = await app.request(`${API_PATHS.SYSTEM_CHANGES_SINCE}?cursor=0`);
  expect(res.status).toBe(200);
  const parsed = ChangesSinceResponseSchema.strict().parse(await res.json());
  return parsed.latest_cursor;
}

describe("F5 文档同步与排除目录变更推进 changes-since 游标（无有效变化不刷事件）", () => {
  it("新增链接、移除链接、排除目录推进游标；无变动空扫不推进游标", async () => {
    const vault = createTempVault();
    writeVaultFile(vault.realDir, "notes/target.md", "# 目标文档\n\n正文。\n");
    writeVaultFile(vault.realDir, "notes/source.md", "# 来源文档\n\n初始无链。\n");

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("boot");

    const c0 = await getLatestCursor(app);

    // 1) 无变动空扫：不得推进游标（避免滥增 changes 事件）
    await services.documents.runSyncedScan("watcher");
    expect(await getLatestCursor(app)).toBe(c0);

    // 2) 文件新增自然引用链接：同步后推进游标
    writeVaultFile(vault.realDir, "notes/source.md", "# 来源文档\n\n见 [[target]]。\n");
    await services.documents.runSyncedScan("watcher");
    const c1 = await getLatestCursor(app);
    expect(c1).toBeGreaterThan(c0);

    // 3) 再次空扫：游标保持 c1
    await services.documents.runSyncedScan("watcher");
    expect(await getLatestCursor(app)).toBe(c1);

    // 4) 移除链接：推进游标
    writeVaultFile(vault.realDir, "notes/source.md", "# 来源文档\n\n已删链。\n");
    await services.documents.runSyncedScan("watcher");
    const c2 = await getLatestCursor(app);
    expect(c2).toBeGreaterThan(c1);

    // 5) 排除目录：经 blacklist_change 同步推进游标
    writeVaultFile(vault.realDir, "private/secret.md", "# 私有\n\n[[target]]\n");
    await services.documents.runSyncedScan("watcher");
    const c3 = await getLatestCursor(app);
    expect(c3).toBeGreaterThan(c2);

    const exRes = await app.request(API_PATHS.SETTINGS_IGNORE_PATHS, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source_root: "default", path_prefix: "private" }),
    });
    expect(exRes.status).toBe(200);
    const c4 = await getLatestCursor(app);
    expect(c4).toBeGreaterThan(c3);
  });
});
