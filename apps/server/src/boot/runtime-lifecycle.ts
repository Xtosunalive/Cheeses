import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { LibraryEntry, MountDemoLibraryResponse } from "@cheeses/shared";
import { appendSyncLogToClosedLibrary } from "../core/closed-library-sync-log.js";
import {
  DEMO_LIBRARY_DISPLAY_NAME,
  materializeDemoLibrarySandbox,
  removeDemoSandboxDirBestEffort,
} from "../core/demo-library.js";
import type { LibraryRegistry } from "../core/library-registry.js";
import type { ReadModelStore } from "../core/read-model.js";
import type { ServerConfig } from "./config.js";
import type { LibraryRuntime } from "./library-runtime.js";

export function buildTargetServerConfig(
  baseConfig: ServerConfig,
  targetRoot: string,
): ServerConfig {
  return {
    ...baseConfig,
    libraryDir: targetRoot,
    libraryRealDir: targetRoot,
    libraryName: path.basename(targetRoot) || targetRoot,
    welcomeMode: false,
    sessionSecret: "",
  };
}

export async function mountDemoLibraryTransition(deps: {
  readonly resolvedRegistryPath: string;
  readonly registry: LibraryRegistry;
  readonly getCurrentRuntime: () => LibraryRuntime | null;
  readonly setCurrentRuntime: (next: LibraryRuntime) => void;
  readonly getActiveStore: () => ReadModelStore | null;
  readonly prepareTargetRuntime: (targetRoot: string, targetId: string) => Promise<LibraryRuntime>;
  readonly waitForWritesIdle: () => Promise<void>;
}): Promise<MountDemoLibraryResponse> {
  await deps.waitForWritesIdle();
  const prevBeforeSwitch = deps.getCurrentRuntime();
  if (prevBeforeSwitch) {
    await prevBeforeSwitch.services.command.runExclusive(async () => {});
  }

  const nextDemoDir = materializeDemoLibrarySandbox(deps.resolvedRegistryPath);
  const existingDemo = deps.registry.findDemoLibrary();
  const targetId = existingDemo?.id ?? crypto.randomUUID();
  let nextRuntime: LibraryRuntime;
  try {
    nextRuntime = await deps.prepareTargetRuntime(nextDemoDir, targetId);
  } catch (err) {
    removeDemoSandboxDirBestEffort(deps.resolvedRegistryPath, nextDemoDir);
    throw err;
  }

  let mounted: { readonly entry: LibraryEntry; readonly previousRootPath: string | null };
  try {
    mounted = deps.registry.upsertDemoLibrary(nextDemoDir, DEMO_LIBRARY_DISPLAY_NAME, targetId);
  } catch (err) {
    await closeRuntimeSafe(nextRuntime, deps.registry, deps.getActiveStore);
    removeDemoSandboxDirBestEffort(deps.resolvedRegistryPath, nextDemoDir);
    throw err;
  }

  const prevRuntime = deps.getCurrentRuntime();
  deps.setCurrentRuntime(nextRuntime);
  if (prevRuntime) {
    await closeRuntimeSafe(prevRuntime, deps.registry, deps.getActiveStore);
  }
  if (mounted.previousRootPath) {
    removeDemoSandboxDirBestEffort(deps.resolvedRegistryPath, mounted.previousRootPath);
  }
  return { active_library_id: mounted.entry.id, library: mounted.entry };
}

/**
 * 安全关闭单库运行态（ADR-119，自 `app.ts` 拆出以保持单文件与函数行数红线）：
 * 先置关闭标记并注入延迟日志通道，再依序停 watcher、释放摘要/向量队列、关 store/collab 并释锁。
 */
export async function closeRuntimeSafe(
  runtime: LibraryRuntime,
  registry: LibraryRegistry,
  getActiveStore: () => ReadModelStore | null,
): Promise<void> {
  runtime.services.documents.markRuntimeClosed((entry) => {
    const state = registry.getState();
    const activeRoot = state.libraries.find((lib) => lib.id === state.active_library_id)?.root_path;
    let activeIsSame = false;
    try {
      activeIsSame =
        activeRoot != null &&
        fs.realpathSync(activeRoot) === fs.realpathSync(runtime.libraryRealDir);
    } catch {
      activeIsSame = false;
    }
    if (activeIsSame) {
      const activeStore = getActiveStore();
      if (activeStore) {
        try {
          activeStore.appendSyncLog(entry);
          return;
        } catch {
          // 当前 store 不可用时落到原库文件极小写入
        }
      }
    }
    appendSyncLogToClosedLibrary(runtime.libraryRealDir, entry);
  });

  try {
    await runtime.services.watcher.close();
  } catch {
    // ignore cleanup error
  }
  try {
    runtime.services.summaryOnDemand.dispose();
  } catch {
    // ignore cleanup error
  }
  try {
    runtime.services.embeddingQueue.dispose();
  } catch {
    // ignore cleanup error
  }
  try {
    if ("close" in runtime.services.store && typeof runtime.services.store.close === "function") {
      runtime.services.store.close();
    }
  } catch {
    // ignore cleanup error
  }
  try {
    runtime.services.documentLinkIndex.clear();
  } catch {
    // ignore cleanup error
  }
  try {
    runtime.services.collab.close();
  } catch {
    // ignore cleanup error
  }
  try {
    runtime.releaseLock();
  } catch {
    // ignore cleanup error
  }
}
