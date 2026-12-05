import {
  API_PATHS,
  AddIgnorePathRequestSchema,
  RemoveIgnorePathRequestSchema,
  UpdateAccessPolicyRequestSchema,
  UpdateAiPreferencesRequestSchema,
  UpdateWatcherRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { DocumentService, WatcherControl } from "../domains/documents/index.js";
import type { AccessPolicyService } from "../domains/ontology/access-policy-service.js";
import type { OntologyService } from "../domains/ontology/index.js";
import type { ProposalService } from "../domains/ontology/proposal-service.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";
import { requireLocalOwner } from "./middleware/auth.js";

/**
 * Settings routes (contract 07 §2.1/§2.2, M5 + M9 + v1.3 ADR-073)：治理配置总览、目录
 * 黑名单增删、实时监听开关、M9 `ai_preferences` 原子更新（不递增 ontology_version）与
 * v1.3 独立访问策略（SETTINGS_ACCESS_POLICY 路由：LocalOwner + `.strict()`
 * + Command，PATCH 同事务重算 `ai_batch_allowed / mcp_accessible` 并完成旧字段升级清理）。
 * - POST/DELETE ignore-paths 后自动触发一次 `blacklist_change` 全量同步（AC-R1-05）；
 * - PATCH watcher 写 `.cheeses/local-mounts.yaml` 偏好并实时启停 chokidar。
 */
export function createSettingsRoutes(
  ontology: OntologyService,
  documents: DocumentService,
  watcher: WatcherControl,
  proposals: ProposalService,
  accessPolicy: AccessPolicyService,
) {
  return new Hono<AppEnv>()
    .get(API_PATHS.SETTINGS, (c) => {
      const result = ontology.getSettingsOverview(watcher.isEnabled());
      return c.json(result, 200);
    })
    .get(API_PATHS.SETTINGS_ACCESS_POLICY, (c) => {
      return c.json(accessPolicy.getAccessPolicy(), 200);
    })
    .patch(API_PATHS.SETTINGS_ACCESS_POLICY, async (c) => {
      requireLocalOwner(c.get("auth"));
      const body = await parseJsonBody(c, UpdateAccessPolicyRequestSchema);
      const result = await accessPolicy.updateAccessPolicy(body, requireLocalOwner(c.get("auth")));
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
    })
    .patch(API_PATHS.SETTINGS_AI_PREFERENCES, async (c) => {
      const body = await parseJsonBody(c, UpdateAiPreferencesRequestSchema);
      const result = await proposals.updateAiPreferences(body, requireLocalOwner(c.get("auth")));
      return c.json(result, 200);
    });
}
