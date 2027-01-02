import {
  API_PATHS,
  CheesesError,
  RegisterLibraryRequestSchema,
  UpdateLibraryRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { LibraryControlService } from "../domains/system/index.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";
import { requireOwner } from "./middleware/auth.js";

function requireLibraryId(rawId: string | undefined): string {
  const id = rawId?.trim();
  if (!id) {
    throw new CheesesError(422, "VALIDATION_ERROR", "缺少知识库 ID。");
  }
  return id;
}

/**
 * 多知识库管理与热切换路由（v3.4 / Rule 8b-1）。
 */
export function createLibraryRoutes(libraryControl: LibraryControlService) {
  return new Hono<AppEnv>()
    .get(API_PATHS.LIBRARIES, (c) => {
      return c.json(libraryControl.list(), 200);
    })
    .post(API_PATHS.LIBRARIES, async (c) => {
      requireOwner(c.get("auth"));
      const body = await parseJsonBody(c, RegisterLibraryRequestSchema);
      const res = await libraryControl.register(body);
      return c.json(res, 201);
    })
    .post(API_PATHS.LIBRARY_DEMO, async (c) => {
      requireOwner(c.get("auth"));
      const res = await libraryControl.mountDemo();
      return c.json(res, 200);
    })
    .post(API_PATHS.LIBRARY_SWITCH, async (c) => {
      requireOwner(c.get("auth"));
      const id = requireLibraryId(c.req.param("id"));
      const res = await libraryControl.switchTo(id);
      return c.json(res, 200);
    })
    .patch(API_PATHS.LIBRARY_BY_ID, async (c) => {
      requireOwner(c.get("auth"));
      const id = requireLibraryId(c.req.param("id"));
      const body = await parseJsonBody(c, UpdateLibraryRequestSchema);
      const res = libraryControl.update(id, body);
      return c.json(res, 200);
    })
    .delete(API_PATHS.LIBRARY_BY_ID, (c) => {
      requireOwner(c.get("auth"));
      const id = requireLibraryId(c.req.param("id"));
      const res = libraryControl.remove(id);
      return c.json(res, 200);
    });
}
