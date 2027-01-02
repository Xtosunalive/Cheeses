import {
  API_PATHS,
  McpPreviewMemoryRequestSchema,
  McpPreviewQueryRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { McpService } from "../domains/mcp/index.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";
import { requireOwner } from "./middleware/auth.js";

/**
 * v3.8 W4：助手视角试查路由（薄路由，100% 复用 `McpPassageGate.previewPassages`）。
 * 显式 `requireOwner` 守卫与全局 `/api/mcp/` 前缀中间件双保险。
 */
export function createMcpPreviewRoutes(mcp: McpService): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.post(API_PATHS.MCP_PREVIEW_QUERY, async (c) => {
    requireOwner(c.get("auth"));
    const input = await parseJsonBody(c, McpPreviewQueryRequestSchema);
    const result = await mcp.previewPassageQuery(input);
    return c.json(result, 200);
  });

  app.post(API_PATHS.MCP_PREVIEW_MEMORY, async (c) => {
    requireOwner(c.get("auth"));
    const input = await parseJsonBody(c, McpPreviewMemoryRequestSchema);
    const result = await mcp.previewMemoryQuery(input);
    return c.json(result, 200);
  });

  return app;
}
