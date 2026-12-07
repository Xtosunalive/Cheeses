import {
  API_PATHS,
  CreateDomainRequestSchema,
  PutDomainStewardsRequestSchema,
  UpdateDomainRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { DocumentService } from "../domains/documents/index.js";
import type { DomainService } from "../domains/ontology/index.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";
import { requireLocalOwner, requireOwner } from "./middleware/auth.js";

/**
 * 生长型逻辑知识域 CRUD routes（契约 07 §2.1「1.0 新」，ADR-049 / VAL-07）：
 * - 列表读通道 + 增删改写路由；写动作全部过全局 LocalOwner 写门（middleware/auth），
 *   并经 DomainService → `command.runExclusive(task, auth)` 串行队列落盘 +
 *   同事务投影重算（域变更 ontology_version +1）；
 * - 删除默认域返 409 `DEFAULT_DOMAIN_LOCKED`；孤儿概念自动回挂默认域。
 */
export function createDomainRoutes(domains: DomainService, documents: DocumentService) {
  return new Hono<AppEnv>()
    .get(API_PATHS.DOMAINS, (c) => {
      return c.json(domains.listDomains(), 200);
    })
    .get(API_PATHS.DOMAIN_ASSETS_TREE, (c) => {
      const id = c.req.param("id");
      return c.json(documents.getDomainAssetsTree(id, c.get("auth")), 200);
    })
    .post(API_PATHS.DOMAINS, async (c) => {
      const body = await parseJsonBody(c, CreateDomainRequestSchema);
      const result = await domains.createDomain(body, requireLocalOwner(c.get("auth")));
      return c.json(result, 200);
    })
    .put(API_PATHS.DOMAIN_STEWARDS, async (c) => {
      const body = await parseJsonBody(c, PutDomainStewardsRequestSchema);
      const result = await domains.updateStewards(
        c.req.param("id"),
        body,
        requireOwner(c.get("auth")),
      );
      return c.json(result, 200);
    })
    .patch(API_PATHS.DOMAIN_BY_ID, async (c) => {
      const body = await parseJsonBody(c, UpdateDomainRequestSchema);
      const result = await domains.updateDomain(
        c.req.param("id"),
        body,
        requireLocalOwner(c.get("auth")),
      );
      return c.json(result, 200);
    })
    .delete(API_PATHS.DOMAIN_BY_ID, async (c) => {
      const result = await domains.deleteDomain(
        c.req.param("id"),
        requireLocalOwner(c.get("auth")),
      );
      return c.json(result, 200);
    });
}
