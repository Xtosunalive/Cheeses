import { API_PATHS } from "@cheeses/shared";
import { Hono } from "hono";
import type { DocumentService } from "../domains/documents/service.js";
import type { SystemService } from "../domains/system/service.js";
import type { AppEnv } from "./helpers.js";

export function createSystemRoutes(system: SystemService, documents: DocumentService) {
  return new Hono<AppEnv>()
    .get(API_PATHS.SYSTEM_STATUS, (c) => {
      const status = system.getStatus();
      return c.json(status, 200);
    })
    .post(API_PATHS.LIBRARY_SCAN, async (c) => {
      // M5：顶栏「立即校准」手动触发走统一同步入口（sync_logs 记 manual_calibrate 流水）。
      const result = await documents.runSyncedScan("manual_calibrate");
      return c.json(result, 200);
    })
    .post(API_PATHS.LIBRARY_REBUILD_INDEX, async (c) => {
      const result = await system.runSyncedRebuild();
      return c.json(result, 200);
    });
}
