import {
  API_PATHS,
  CreateAccountRequestSchema,
  OrgSyncRequestSchema,
  UpdateAccountRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { OrgService } from "../domains/org/index.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";
import { requireOwner } from "./middleware/auth.js";

/**
 * 组织主数据与账号路由（契约 07 §4.2 / Rule 8b-1）。
 */
export function createOrgRoutes(orgService: OrgService) {
  return new Hono<AppEnv>()
    .get(API_PATHS.ORG_USERS, (c) => {
      return c.json(orgService.listUsers(), 200);
    })
    .get(API_PATHS.ORG_DEPARTMENTS, (c) => {
      return c.json(orgService.listDepartments(), 200);
    })
    .post(API_PATHS.ORG_SYNC, async (c) => {
      const auth = requireOwner(c.get("auth"));
      const body = await parseJsonBody(c, OrgSyncRequestSchema);
      const result = await orgService.syncOrganization(body, auth);
      return c.json(result, 200);
    })
    .post(API_PATHS.ORG_ACCOUNTS, async (c) => {
      const auth = requireOwner(c.get("auth"));
      const body = await parseJsonBody(c, CreateAccountRequestSchema);
      const account = orgService.createAccount(body, auth);
      return c.json({ account }, 200);
    })
    .patch(API_PATHS.ORG_ACCOUNT_BY_ID, async (c) => {
      const auth = requireOwner(c.get("auth"));
      const body = await parseJsonBody(c, UpdateAccountRequestSchema);
      const account = orgService.updateAccount(c.req.param("id"), body, auth);
      return c.json({ account }, 200);
    });
}
