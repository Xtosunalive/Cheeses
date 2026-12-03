import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  ApiErrorEnvelopeSchema,
  DocumentsTreeResponseSchema,
  GetSettingsResponseSchema,
  IgnorePathsResponseSchema,
  RebuildIndexResponseSchema,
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

const openWatchers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  for (const watcher of openWatchers.splice(0)) {
    await watcher.close();
  }
});

describe("settings 域接口 (契约 07 §2.1/§2.2)：GET 总览、ignore-paths 增删、watcher 开关与 system/status 新 8 字段", () => {
  it("serves GET /api/settings with the exact strict shape (ontology_version + ignore_paths + watcher_enabled default true)", async () => {
    const vault = createTempVault();
    writeVaultFile(vault.realDir, "notes/a.md", "# A\n提及 [[概念甲]]。\n");

    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    openWatchers.push(services.watcher);

    const res = await jsonRequest(app, "GET", API_PATHS.SETTINGS);
    expect(res.status).toBe(200);
    const settings = GetSettingsResponseSchema.parse(res.json);
    expect(Object.keys(settings).sort()).toEqual([
      "ignore_paths",
      "ontology_version",
      "watcher_enabled",
    ]);
    expect(settings.ignore_paths).toEqual([]);
    expect(settings.watcher_enabled).toBe(false);
    expect(settings.ontology_version).toBeGreaterThanOrEqual(1);
  });

  it("adds / removes ignore paths with normalization, defaults, restored_docs_count semantics, and watcher toggle round trip", async () => {
    const vault = createTempVault();
    writeVaultFile(vault.realDir, "notes/a.md", "# A\n提及 [[概念甲]]。\n");
    writeVaultFile(vault.realDir, "archive/old.md", "# 旧档\n提及 [[旧档概念]]。\n");

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();
    await services.watcher.start();
    openWatchers.push(services.watcher);

    // POST：省略 source_root 默认 "default"；尾斜杠规范化剥离
    const addRes = await jsonRequest(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "archive/",
    });
    expect(addRes.status).toBe(200);
    const added = IgnorePathsResponseSchema.parse(addRes.json);
    expect(added.ignore_paths).toHaveLength(1);
    expect(added.ignore_paths[0]?.source_root).toBe("default");
    expect(added.ignore_paths[0]?.path_prefix).toBe("archive");
    expect(typeof added.ignore_paths[0]?.added_at).toBe("string");

    // 默认树面排除 + 移出返回 restored_docs_count（>0 时携带）
    const treeWhileBlacklisted = DocumentsTreeResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.DOCUMENTS_TREE)).json,
    );
    expect(treeWhileBlacklisted.total).toBe(1);

    const removeRes = await jsonRequest(app, "DELETE", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "archive",
    });
    expect(removeRes.status).toBe(200);
    const removed = IgnorePathsResponseSchema.parse(removeRes.json);
    expect(removed.ignore_paths).toHaveLength(0);
    expect(removed.restored_docs_count).toBe(1);

    // 无文档前缀：移出省略 restored_docs_count
    await jsonRequest(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, { path_prefix: "empty-dir" });
    const removeEmptyRes = await jsonRequest(app, "DELETE", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "empty-dir",
    });
    expect(removeEmptyRes.status).toBe(200);
    const removedEmpty = IgnorePathsResponseSchema.parse(removeEmptyRes.json);
    expect(removedEmpty.restored_docs_count).toBeUndefined();
    expect(removedEmpty.ignore_paths).toHaveLength(0);

    // PATCH watcher：true ↔ false 往返并持久化 local-mounts.yaml
    const patchOff = await jsonRequest(app, "PATCH", API_PATHS.SETTINGS_WATCHER, {
      enabled: false,
    });
    expect(patchOff.status).toBe(200);
    expect(UpdateWatcherResponseSchema.parse(patchOff.json)).toEqual({ watcher_enabled: false });
    expect(loadLocalMounts(vault.realDir).watcherEnabled).toBe(false);

    const patchOn = await jsonRequest(app, "PATCH", API_PATHS.SETTINGS_WATCHER, { enabled: true });
    expect(patchOn.status).toBe(200);
    expect(UpdateWatcherResponseSchema.parse(patchOn.json)).toEqual({ watcher_enabled: true });
    expect(loadLocalMounts(vault.realDir).watcherEnabled).toBe(true);

    const settingsFinal = GetSettingsResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.SETTINGS)).json,
    );
    expect(settingsFinal.watcher_enabled).toBe(true);
  });

  it("rejects unknown source_root alias (VAL-06), strict extra fields (422), and serves the new 8-field GET /api/system/status", async () => {
    const vault = createTempVault();
    writeVaultFile(vault.realDir, "notes/a.md", "# A\n提及 [[概念甲]]。\n");

    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    openWatchers.push(services.watcher);

    // VAL-06：非 default 的未知文档源别名 -> 422
    const unknownRootRes = await jsonRequest(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
      source_root: "ext-notes",
      path_prefix: "somewhere",
    });
    expect(unknownRootRes.status).toBe(422);
    ApiErrorEnvelopeSchema.parse(unknownRootRes.json);

    // strict：未允许的额外字段 -> 422
    const extraFieldRes = await jsonRequest(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "archive",
      unexpected: true,
    });
    expect(extraFieldRes.status).toBe(422);
    const extraEnv = ApiErrorEnvelopeSchema.parse(extraFieldRes.json);
    expect(extraEnv.error.code).toBe("VALIDATION_ERROR");

    // 新 8 字段 status（contract 07 §2.2 / M5）
    const statusRes = await jsonRequest(app, "GET", API_PATHS.SYSTEM_STATUS);
    expect(statusRes.status).toBe(200);
    const status = SystemStatusResponseSchema.parse(statusRes.json);
    expect(status.git_available).toBe(false);
    expect(status.last_synced_at).not.toBeNull();
    expect(status.watcher_enabled).toBe(false);
    expect(status.recent_sync_events.some((e) => e.trigger === "boot" && e.status === "ok")).toBe(
      true,
    );
    expect(status.counts.docs).toBe(1);
    expect(status.load_error).toBeNull();
  });

  it("records the rebuild-index fallback into sync_logs (AC-R6-01): ok entry with counts on success, error entry containing 「重建」 + message before rethrowing 422", async () => {
    const vault = createTempVault();
    writeVaultFile(vault.realDir, "notes/a.md", "# A\n提及 [[概念甲]]。\n");

    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    openWatchers.push(services.watcher);

    // 成功：sync_logs 新增 ok 条目（summary 含「重建」与计数），last_synced_at 刷新
    const rebuildRes = await jsonRequest(app, "POST", API_PATHS.LIBRARY_REBUILD_INDEX);
    expect(rebuildRes.status).toBe(200);
    const rebuilt = RebuildIndexResponseSchema.parse(rebuildRes.json);
    const okLog = services.store
      .listRecentSyncLogs(50)
      .find((entry) => entry.status === "ok" && entry.summary.includes("重建"));
    expect(okLog).toBeDefined();
    expect(okLog?.summary).toContain(
      `重建本地搜索索引：概念 ${rebuilt.concepts_count}、关系 ${rebuilt.relations_count}、文档 ${rebuilt.documents_count}`,
    );
    const statusAfterOk = SystemStatusResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.SYSTEM_STATUS)).json,
    );
    expect(statusAfterOk.recent_sync_events.some((e) => e.id === okLog?.id)).toBe(true);

    // 失败：植入坏真身 YAML（relations.yaml 语法损坏 -> rebuildFromDisk 记 load_error）->
    // 重建抛 422，且 sync_logs 记 error 条目（summary 含「重建」与中文错误消息）
    writeVaultFile(
      vault.realDir,
      "ontology/relations.yaml",
      'spec_version: "1.0"\nontology_version: [1\nrelations: []\n',
    );
    const brokenRebuildRes = await jsonRequest(app, "POST", API_PATHS.LIBRARY_REBUILD_INDEX);
    expect(brokenRebuildRes.status).toBe(422);
    const brokenEnv = ApiErrorEnvelopeSchema.parse(brokenRebuildRes.json);
    expect(brokenEnv.error.code).toBe("VALIDATION_ERROR");

    const errorLog = services.store
      .listRecentSyncLogs(50)
      .find((entry) => entry.status === "error");
    expect(errorLog).toBeDefined();
    expect(errorLog?.trigger).toBe("manual_calibrate");
    expect(errorLog?.summary).toContain("重建本地搜索索引失败");
    expect(errorLog?.summary.length).toBeGreaterThan("重建本地搜索索引失败".length);
  });
});
