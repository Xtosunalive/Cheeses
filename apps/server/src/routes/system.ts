import {
  API_PATHS,
  AuditLogsQuerySchema,
  ChangesSinceQuerySchema,
  CheesesError,
  CreatePiiItemRequestSchema,
  DeletePiiItemRequestSchema,
  UpdateAuditRetentionRequestSchema,
  UpdatePiiItemRequestSchema,
  UpdatePiiSettingsRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { DocumentService } from "../domains/documents/index.js";
import type {
  ChangesCursorService,
  SecuritySettingsService,
  SystemService,
} from "../domains/system/index.js";
import { type AppEnv, parseJsonBody, parseQuery } from "./helpers.js";

/**
 * System & 本机安全配置 routes（契约 07 §2.1/§2.2）：
 * - 既有：系统状态查询、库扫描校准与索引重建；
 * - 1.0 新（M8，全部写端点过全局 LocalOwner 写门 + zod strict，0600 私有区经
 *   `SecuritySettingsService` → `LocalSecurityManager` 原子写，不经 Command）：
 *   安全设置总览、PII 策略部分更新（含内置开关与白名单操作式写通道）、个人敏感项
 *   CRUD（非法正则 422 `PII_PATTERN_INVALID`）、审计保留天数调整（更新后立即清理
 *   过期日志）、统一审计流水归并查询（sync + AI/PII/MCP，不含正文）。
 */
export function createSystemRoutes(
  system: SystemService,
  documents: DocumentService,
  security: SecuritySettingsService,
  changesCursor?: ChangesCursorService,
) {
  return new Hono<AppEnv>()
    .get(API_PATHS.SYSTEM_STATUS, (c) => {
      const status = system.getStatus(c.get("auth"));
      return c.json(status, 200);
    })
    .get(API_PATHS.SYSTEM_CHANGES_SINCE, (c) => {
      const query = parseQuery(c, ChangesSinceQuerySchema);
      const result = changesCursor
        ? changesCursor.getChangesSince(query)
        : { cursor: query.cursor, latest_cursor: 0, changes: [] };
      return c.json(result, 200);
    })
    .post(API_PATHS.LIBRARY_SCAN, async (c) => {
      const auth = c.get("auth");
      const canScan =
        auth.kind === "user" &&
        (auth.system_role === "owner" || auth.steward_domain_ids.length > 0);
      if (!canScan) {
        throw new CheesesError(
          403,
          "ROLE_FORBIDDEN",
          "仅系统管理员或知识域维护者可执行库扫描校准。",
        );
      }
      // M5：顶栏「立即校准」手动触发走统一同步入口（sync_logs 记 manual_calibrate 流水）。
      const result = await documents.runSyncedScan("manual_calibrate");
      return c.json({ ...result, pending_count: system.getVisiblePendingCount(auth) }, 200);
    })
    .post(API_PATHS.LIBRARY_REBUILD_INDEX, async (c) => {
      const auth = c.get("auth");
      if (auth.kind !== "user" || auth.system_role !== "owner") {
        throw new CheesesError(403, "ROLE_FORBIDDEN", "仅系统管理员可执行索引重建。");
      }
      const result = await system.runSyncedRebuild();
      return c.json(result, 200);
    })
    .get(API_PATHS.SETTINGS_SECURITY, (c) => {
      return c.json(security.getSecuritySettings(), 200);
    })
    .patch(API_PATHS.SETTINGS_PII, async (c) => {
      const body = await parseJsonBody(c, UpdatePiiSettingsRequestSchema);
      return c.json(security.updatePiiSettings(body), 200);
    })
    .post(API_PATHS.SETTINGS_PII_ITEMS, async (c) => {
      const body = await parseJsonBody(c, CreatePiiItemRequestSchema);
      return c.json(security.createPiiItem(body), 200);
    })
    .patch(API_PATHS.SETTINGS_PII_ITEMS, async (c) => {
      const body = await parseJsonBody(c, UpdatePiiItemRequestSchema);
      return c.json(security.updatePiiItem(body), 200);
    })
    .delete(API_PATHS.SETTINGS_PII_ITEMS, async (c) => {
      const body = await parseJsonBody(c, DeletePiiItemRequestSchema);
      return c.json(security.removePiiItem(body), 200);
    })
    .patch(API_PATHS.SETTINGS_AUDIT_RETENTION, async (c) => {
      const body = await parseJsonBody(c, UpdateAuditRetentionRequestSchema);
      return c.json(security.updateAuditRetention(body), 200);
    })
    .get(API_PATHS.AUDIT_LOGS, (c) => {
      const query = parseQuery(c, AuditLogsQuerySchema);
      return c.json(security.listAuditLogs(query), 200);
    });
}
