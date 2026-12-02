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
      const result = await documents.scanLibrary();
      return c.json(result, 200);
    })
    .post(API_PATHS.LIBRARY_REBUILD_INDEX, async (c) => {
      const result = await system.rebuildIndex();
      return c.json(result, 200);
    });
}
