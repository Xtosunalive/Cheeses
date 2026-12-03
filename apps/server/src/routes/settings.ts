import {
  API_PATHS,
  AddIgnorePathRequestSchema,
  RemoveIgnorePathRequestSchema,
  UpdateWatcherRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { DocumentService, WatcherControl } from "../domains/documents/index.js";
import type { OntologyService } from "../domains/ontology/index.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";

/**
 * Settings routes (contract 07 §2.1/§2.2, M5)：治理配置总览、目录黑名单增删与实时监听开关。
 * - POST/DELETE ignore-paths 后自动触发一次 `blacklist_change` 全量同步（AC-R1-05：
 *   移出黑名单自动扫回纳管且不吞漂移）并通知 watcher 重建目录监视树（兼容 Linux per-dir）；
 *   仅 DELETE 返回 `restored_docs_count`。
 * - PATCH watcher 写 `.cheeses/local-mounts.yaml` 偏好并实时启停 chokidar。
 */
export function createSettingsRoutes(
  ontology: OntologyService,
  documents: DocumentService,
  watcher: WatcherControl,
) {
  return new Hono<AppEnv>()
    .get(API_PATHS.SETTINGS, (c) => {
      const result = ontology.getSettingsOverview(watcher.isEnabled());
      return c.json(result, 200);
    })
    .post(API_PATHS.SETTINGS_IGNORE_PATHS, async (c) => {
      const body = await parseJsonBody(c, AddIgnorePathRequestSchema);
      const added = await ontology.addIgnorePath(body);
      await documents.runSyncedScan("blacklist_change");
      await watcher.onIgnorePathsChanged();
      return c.json({ ignore_paths: added.ignore_paths }, 200);
    })
    .delete(API_PATHS.SETTINGS_IGNORE_PATHS, async (c) => {
      const body = await parseJsonBody(c, RemoveIgnorePathRequestSchema);
      const removed = await ontology.removeIgnorePath(body);
      await documents.runSyncedScan("blacklist_change");
      await watcher.onIgnorePathsChanged();
      const restoredDocsCount = documents.countRestoredDocsUnderPrefix(body.path_prefix);
      return c.json(
        restoredDocsCount > 0
          ? { ignore_paths: removed.ignore_paths, restored_docs_count: restoredDocsCount }
          : { ignore_paths: removed.ignore_paths },
        200,
      );
    })
    .patch(API_PATHS.SETTINGS_WATCHER, async (c) => {
      const body = await parseJsonBody(c, UpdateWatcherRequestSchema);
      const result = await documents.setWatcherEnabled(body.enabled);
      return c.json(result, 200);
    });
}
