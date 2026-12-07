import { API_PATHS } from "@cheeses/shared";
import { Hono } from "hono";
import type { AuditChainService } from "../domains/system/index.js";
import type { AppEnv } from "./helpers.js";
import { requireOwner } from "./middleware/auth.js";

/**
 * 哈希审计链完整性核验路由（契约 07 §4.2 / AC-R15-03）。
 */
export function createAuditRoutes(auditChainService: AuditChainService) {
  return new Hono<AppEnv>().get(API_PATHS.AUDIT_CHAIN_VERIFY, (c) => {
    requireOwner(c.get("auth"));
    return c.json(auditChainService.verifyChain(), 200);
  });
}
