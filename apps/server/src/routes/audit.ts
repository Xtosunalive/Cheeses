import { API_PATHS } from "@cheeses/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AuditChainService } from "../domains/system/index.js";
import { type AppEnv, parseQuery } from "./helpers.js";
import { requireOwner } from "./middleware/auth.js";

/**
 * 哈希审计链完整性核验路由（契约 07 §4.2 / AC-R15-03）。
 */
export function createAuditRoutes(auditChainService: AuditChainService) {
  const AuditEntriesQuerySchema = z.strictObject({
    limit: z.coerce
      .number()
      .int()
      .min(1, "limit 不能小于 1")
      .max(200, "limit 不能大于 200")
      .optional()
      .default(50),
  });

  return new Hono<AppEnv>()
    .get(API_PATHS.AUDIT_CHAIN_VERIFY, (c) => {
      requireOwner(c.get("auth"));
      return c.json(auditChainService.verifyChain(), 200);
    })
    .get(API_PATHS.AUDIT_ENTRIES, (c) => {
      const query = parseQuery(c, AuditEntriesQuerySchema);
      return c.json(auditChainService.listOperationEntries(query, c.get("auth")), 200);
    });
}
