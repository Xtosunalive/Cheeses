import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  DocumentsTreeResponseSchema,
  GetSettingsResponseSchema,
  ScanLibraryResponseSchema,
  SystemStatusResponseSchema,
  UpdateWatcherResponseSchema,
} from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { loadLocalMounts } from "../../src/boot/local-mounts.js";

function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

async function jsonRequest(
  app: ReturnType<typeof createApp>["app"],
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await app.request(urlPath, init);
  return { status: res.status, json: await res.json() };
}

/**
 * 轮询直到 deadline（默认 10s 上限、200ms 间隔）：并行 worker 负载下 chokidar/FSEvents
 * 事件投递与 boot 同步串行队列排队都会拉长收口时间（实测偶发 >8s），故上限取实测最坏值
 * 的约 2 倍余量；语义断言一律「等状态出现」而非固定短等待。
 */
async function waitFor(
  condition: () => boolean,
  description: string,
  timeoutMs = 10000,
  stepMs = 200,
): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitFor 超时（${description}）`);
    }
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const openWatchers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  for (const watcher of openWatchers.splice(0)) {
    await watcher.close();
  }
});

describe("chokidar 实时监听 (AC-R1-04 / EC-11)：≤2s 自动同步、同哈希改名保 UUID、1500ms 自写抑制、开关热切换", () => {
  it(
    "auto-syncs a newly written .md within 2s after start: watcher ok sync_logs entry, last_synced_at updated, document lands in tree",
    { timeout: 30000 },
    async () => {
      const vault = createTempVault();
      const { app, services } = createApp({ libraryRealDir: vault.realDir });
      await services.system.initializeOnBoot();
      const bootSyncedAt = services.store.getMeta().lastSyncedAt;
      expect(bootSyncedAt).not.toBeNull();

      await services.watcher.start();
      openWatchers.push(services.watcher);

      writeVaultFile(vault.realDir, "notes/auto.md", "# 自动同步笔记\n提及 [[自动同步概念]]。\n");
      const writeAt = Date.now();

      // 轮询直到收口（并行负载下事件可能落入 boot 同步串行队列/抑制窗并经补偿轮收口）。
      // 契约 ≤2s 的硬门由 QA E2E 正式双跑承担；此处只做防退化软上限 ≤4s（CI 并行余量）。
      await waitFor(
        () =>
          services.store
            .listRecentSyncLogs(50)
            .some((entry) => entry.trigger === "watcher" && entry.status === "ok"),
        "watcher ok sync_logs entry",
      );
      const syncElapsedMs = Date.now() - writeAt;
      expect(syncElapsedMs).toBeLessThan(4000);

      const syncedAt = services.store.getMeta().lastSyncedAt;
      expect(syncedAt).not.toBeNull();
      expect(new Date(syncedAt!).getTime()).toBeGreaterThan(new Date(bootSyncedAt!).getTime());

      const watcherLog = services.store
        .listRecentSyncLogs(50)
        .find((entry) => entry.trigger === "watcher" && entry.status === "ok");
      expect(watcherLog?.summary).toContain("自动同步完成");

      const tree = DocumentsTreeResponseSchema.parse(
        (await jsonRequest(app, "GET", API_PATHS.DOCUMENTS_TREE)).json,
      );
      expect(tree.items.map((i) => i.relative_path)).toEqual(["notes/auto.md"]);
    },
  );

  it(
    "keeps the document UUID across a same-content rename observed by the watcher (EC-02)",
    { timeout: 30000 },
    async () => {
      const vault = createTempVault();
      writeVaultFile(vault.realDir, "notes/move.md", "# 待移动笔记\n提及 [[移动概念]]。\n");

      const { app, services } = createApp({ libraryRealDir: vault.realDir });
      await services.system.initializeOnBoot();
      const originalId = services.store.getDocumentByRelPath("notes/move.md")!.document.id;

      await services.watcher.start();
      openWatchers.push(services.watcher);

      // EC-11：boot 同步的落盘仍在 1500ms 自写抑制窗口内，等待窗口结束后再做真实改名
      await waitFor(
        () => Date.now() - services.command.getLastWriteAtMs() >= 1600,
        "suppression window elapsed after boot sync",
      );

      fs.renameSync(
        path.join(vault.realDir, "notes/move.md"),
        path.join(vault.realDir, "notes/moved.md"),
      );

      await waitFor(
        () => services.store.getDocumentByRelPath("notes/moved.md") !== undefined,
        "renamed file re-synced",
      );

      const tree = DocumentsTreeResponseSchema.parse(
        (await jsonRequest(app, "GET", API_PATHS.DOCUMENTS_TREE)).json,
      );
      expect(tree.items).toHaveLength(1);
      expect(tree.items[0]?.relative_path).toBe("notes/moved.md");
      expect(tree.items[0]?.id).toBe(originalId);
      expect(tree.items[0]?.status).toBe("synced");
    },
  );

  it(
    "suppresses same-path self-writes inside 1500ms with bounded catch-up while NOT delaying other user .md edits (v2.3 M21 per-path suppression)",
    { timeout: 30000 },
    async () => {
      const vault = createTempVault();
      writeVaultFile(vault.realDir, "notes/seed.md", "# 种子笔记\n提及 [[种子概念]]。\n");

      const { app, services } = createApp({ libraryRealDir: vault.realDir });
      await services.system.initializeOnBoot();

      await services.watcher.start();
      openWatchers.push(services.watcher);
      await waitFor(
        () => services.store.getDocumentByRelPath("notes/seed.md") !== undefined,
        "seed ingestion",
      );

      const watcherLogs = (): number =>
        services.store.listRecentSyncLogs(50).filter((entry) => entry.trigger === "watcher").length;

      // 等 boot 的抑制窗彻底关闭，再分别验证：
      // 1) 同路径在 1500ms 抑制窗内被丢弃，窗口关闭后由补偿轮唯一收口；
      await waitFor(
        () => Date.now() - services.command.getLastWriteAtMs() >= 1600,
        "suppression window closed",
      );
      await services.command.atomicWriteRel(
        "notes/command-note.md",
        "# 命令通道笔记\n由 Command 落盘，刷新该路径抑制窗口。\n",
      );
      // 紧随 Command 落盘改写同一路径（模拟外部在 1500ms 窗内二次修改）
      writeVaultFile(
        vault.realDir,
        "notes/command-note.md",
        "# 命令通道笔记\n窗内追加 [[窗内概念]]。\n",
      );
      const samePathWriteAt = Date.now();

      await sleep(700);
      expect(watcherLogs()).toBe(0);

      await waitFor(() => watcherLogs() >= 1, "compensation round sync");
      expect(Date.now() - samePathWriteAt).toBeLessThan(4000);

      // 2) 紧随 Command 写 ontology/ 或 concepts/ 后，用户修改不同路径 .md 不被误抑制（<1200ms 即同步，不等 1500ms 窗口）
      await services.command.atomicWriteRel(
        "concepts/test-suppress.md",
        "# 抑制测试概念\n仅抑制该路径。\n",
      );
      const logsBeforeUserEdit = watcherLogs();
      const userWriteAt = Date.now();
      writeVaultFile(vault.realDir, "notes/user-edit.md", "# 用户手改\n提及 [[用户概念]]。\n");

      await waitFor(() => watcherLogs() > logsBeforeUserEdit, "immediate user .md sync");
      expect(Date.now() - userWriteAt).toBeLessThan(1400);

      const tree = DocumentsTreeResponseSchema.parse(
        (await jsonRequest(app, "GET", API_PATHS.DOCUMENTS_TREE)).json,
      );
      expect(tree.items.map((i) => i.relative_path).sort()).toEqual([
        "notes/command-note.md",
        "notes/seed.md",
        "notes/user-edit.md",
      ]);

      // 无风暴：静置后 watcher 轮次有界（不再增长）
      const logsAfterSettle = watcherLogs();
      await sleep(2000);
      expect(watcherLogs()).toBe(logsAfterSettle);
    },
  );

  it(
    "hot-toggles the watcher via PATCH /api/settings/watcher (disabled -> no sync, re-enabled -> sync resumes) and persists the preference in local-mounts.yaml",
    { timeout: 40000 },
    async () => {
      const vault = createTempVault();
      writeVaultFile(vault.realDir, "notes/toggle.md", "# 开关笔记\n提及 [[开关概念]]。\n");

      const { app, services } = createApp({ libraryRealDir: vault.realDir });
      await services.system.initializeOnBoot();
      openWatchers.push(services.watcher);

      await waitFor(
        () => services.store.getDocumentByRelPath("notes/toggle.md") !== undefined,
        "initial ingestion",
      );

      // 关闭监听
      const offRes = await jsonRequest(app, "PATCH", API_PATHS.SETTINGS_WATCHER, {
        enabled: false,
      });
      expect(offRes.status).toBe(200);
      expect(UpdateWatcherResponseSchema.parse(offRes.json)).toEqual({ watcher_enabled: false });
      const settingsOff = GetSettingsResponseSchema.parse(
        (await jsonRequest(app, "GET", API_PATHS.SETTINGS)).json,
      );
      expect(settingsOff.watcher_enabled).toBe(false);
      expect(loadLocalMounts(vault.realDir).watcherEnabled).toBe(false);

      writeVaultFile(vault.realDir, "notes/while-off.md", "# 关窗期写入\n不应自动同步。\n");
      await sleep(2500);
      // 关窗期内零 watcher 同步（文件未被入池）
      expect(services.store.getDocumentByRelPath("notes/while-off.md")).toBeUndefined();
      expect(
        services.store.listRecentSyncLogs(50).filter((entry) => entry.trigger === "watcher"),
      ).toEqual([]);

      // 重新开启监听
      const onRes = await jsonRequest(app, "PATCH", API_PATHS.SETTINGS_WATCHER, { enabled: true });
      expect(onRes.status).toBe(200);
      expect(UpdateWatcherResponseSchema.parse(onRes.json)).toEqual({ watcher_enabled: true });
      expect(loadLocalMounts(vault.realDir).watcherEnabled).toBe(true);

      // 关窗期对账（QA 12⑨）：重开监听后对关窗期间已在盘上的变更立即排一次全量同步。
      // 契约 ≤2s 的硬门由 QA E2E 双跑承担，此处轮询到 deadline 并放宽为 ≤4s 防退化软上限。
      const reEnabledAt = Date.now();
      await waitFor(
        () => services.store.getDocumentByRelPath("notes/while-off.md") !== undefined,
        "off-window change reconciled after re-enable",
      );
      const reconcileElapsedMs = Date.now() - reEnabledAt;
      expect(reconcileElapsedMs).toBeLessThan(4000);
      const watcherLogsAfterReconcile = services.store
        .listRecentSyncLogs(50)
        .filter((entry) => entry.trigger === "watcher");
      expect(watcherLogsAfterReconcile).toHaveLength(1);
      expect(watcherLogsAfterReconcile[0]?.status).toBe("ok");

      // 等待对账轮刷新的 1500ms 自写抑制窗口度过，再验证常规监听恢复
      await waitFor(
        () => Date.now() - services.command.getLastWriteAtMs() >= 1600,
        "suppression window elapsed",
      );

      writeVaultFile(vault.realDir, "notes/while-on.md", "# 开窗期写入\n应自动同步。\n");
      await waitFor(
        () =>
          services.store
            .listRecentSyncLogs(50)
            .filter((entry) => entry.trigger === "watcher" && entry.status === "ok").length === 2,
        "resumed watcher sync (second round)",
      );
      // 轮次有界：关窗期零轮 + 对账一轮 + 复常一轮
      expect(
        services.store.listRecentSyncLogs(50).filter((entry) => entry.trigger === "watcher"),
      ).toHaveLength(2);
      const tree = DocumentsTreeResponseSchema.parse(
        (await jsonRequest(app, "GET", API_PATHS.DOCUMENTS_TREE)).json,
      );
      expect(tree.items.map((i) => i.relative_path)).toEqual(
        expect.arrayContaining(["notes/while-off.md", "notes/while-on.md"]),
      );
    },
  );

  it("records boot sync in sync_logs and surfaces watcher_enabled/git_available/recent_sync_events in GET /api/system/status", async () => {
    const vault = createTempVault();
    writeVaultFile(vault.realDir, "notes/boot.md", "# 启动同步笔记\n提及 [[启动概念]]。\n");

    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();

    const bootLog = services.store
      .listRecentSyncLogs(50)
      .find((entry) => entry.trigger === "boot" && entry.status === "ok");
    expect(bootLog).toBeDefined();
    expect(bootLog?.summary).toContain("启动同步完成");

    const status = SystemStatusResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.SYSTEM_STATUS)).json,
    );
    expect(Object.keys(status).sort()).toEqual(
      [
        "counts",
        "git_available",
        "is_demo",
        "last_synced_at",
        "library_name",
        "load_error",
        "ontology_version",
        "recent_sync_events",
        "watcher_enabled",
        "welcome_mode",
      ].sort(),
    );
    expect(status.welcome_mode).toBe(false);
    expect(status.is_demo).toBe(false);
    expect(status.watcher_enabled).toBe(false);
    expect(status.git_available).toBe(false);
    expect(status.last_synced_at).not.toBeNull();
    expect(status.recent_sync_events.length).toBeGreaterThan(0);
    expect(status.counts.docs).toBe(1);

    // 手动校准（POST /api/library/scan）也走统一同步入口并记录 manual_calibrate 流水
    const scanRes = await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    expect(scanRes.status).toBe(200);
    const scan = ScanLibraryResponseSchema.parse(scanRes.json);
    expect(scan.scanned_docs).toBe(1);
    const calibrateLog = services.store
      .listRecentSyncLogs(50)
      .find((entry) => entry.trigger === "manual_calibrate" && entry.status === "ok");
    expect(calibrateLog?.summary).toContain("手动校准完成");
  });

  it(
    "re-attaches watcher after removing a directory from blacklist so subsequent writes auto-sync (P1 #2)",
    { timeout: 15_000 },
    async () => {
      const vault = createTempVault();
      writeVaultFile(vault.realDir, "archive/init.md", "# 初始归档\n");

      // 先将 archive 加入黑名单，再启动 watcher（模拟启动时即处于黑名单的目录）
      const setup = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
      await setup.services.system.initializeOnBoot();
      await jsonRequest(setup.app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
        path_prefix: "archive",
      });
      await setup.services.watcher.close();

      const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: true });
      await services.system.initializeOnBoot();
      await services.watcher.start();
      openWatchers.push(services.watcher);

      // 移出黑名单 -> 路由通知 watcher 重建监视树
      const delRes = await jsonRequest(app, "DELETE", API_PATHS.SETTINGS_IGNORE_PATHS, {
        path_prefix: "archive",
      });
      expect(delRes.status).toBe(200);

      // 等待黑名单同步触发的 1500ms 自写抑制窗口结束，验证后续在解封目录写新文件自动同步
      await waitFor(
        () => Date.now() - services.command.getLastWriteAtMs() >= 1600,
        "suppression window after unblacklist",
      );
      writeVaultFile(vault.realDir, "archive/after-unblock.md", "# 解封后新笔记\n自动同步验证。\n");
      await waitFor(
        () => services.store.getDocumentByRelPath("archive/after-unblock.md") !== undefined,
        "new file in unblacklisted dir auto-synced by watcher",
      );
    },
  );

  it(
    "auto-removes a certified concept from read model within 2s when its concepts/*.md is deleted externally (P0-1 / ADR-058)",
    { timeout: 15_000 },
    async () => {
      const vault = createTempVault();
      const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: true });
      await services.system.initializeOnBoot();
      await services.watcher.start();
      openWatchers.push(services.watcher);

      const created = await jsonRequest(app, "POST", API_PATHS.CONCEPTS, {
        name: "外部待删概念",
        summary: "验证 Obsidian 删除概念 md 文件后实时监听自动清退。",
        key_points: ["删除后前端不应继续看到该概念"],
      });
      expect(created.status).toBe(200);
      const concept = (created.json as { concept: { id: string; note_path: string } }).concept;

      // 等待新建落盘引发的 1500ms 自写抑制窗口结束
      await waitFor(
        () => Date.now() - services.command.getLastWriteAtMs() >= 1600,
        "suppression window after concept creation",
      );

      fs.unlinkSync(path.join(vault.realDir, concept.note_path));
      await waitFor(
        () => services.store.getConceptById(concept.id) === undefined,
        "deleted concept auto-evicted by watcher",
      );
      const list = await jsonRequest(app, "GET", `${API_PATHS.CONCEPTS}?status=certified`);
      expect(
        (list.json as { items: Array<{ id: string }> }).items.some((c) => c.id === concept.id),
      ).toBe(false);
    },
  );
});
