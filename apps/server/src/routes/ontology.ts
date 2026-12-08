import {
  API_PATHS,
  ConceptTypeUpdateRequestSchema,
  ConceptTypeUpsertRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { ConceptTypesService } from "../domains/ontology/index.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";
import { requireOwner } from "./middleware/auth.js";

/**
 * v3.0 M24 概念类型路由（VAL-13，契约 07）：`GET` 任意已认证身份可读；`POST/PUT/DELETE`
 * 仅限 Owner（路由级 `requireOwner` 先拦 403，域服务内 belt-and-braces 复检）。写响应
 * 回写后全量类型注册表（前端免二次拉取）；Rule 8b-1：写动作一律经域门面发起，零直引
 * core/store；Rule 9：全局 AuthStack 先行，未认证统一 401。
 */
export function createOntologyRoutes(conceptTypes: ConceptTypesService) {
  return new Hono<AppEnv>()
    .get(API_PATHS.ONTOLOGY_CONCEPT_TYPES, (c) => {
      return c.json(conceptTypes.listConceptTypes(), 200);
    })
    .post(API_PATHS.ONTOLOGY_CONCEPT_TYPES, async (c) => {
      const auth = requireOwner(c.get("auth"));
      const body = await parseJsonBody(c, ConceptTypeUpsertRequestSchema);
      return c.json(await conceptTypes.upsertConceptType(body, auth), 200);
    })
    .put(API_PATHS.ONTOLOGY_CONCEPT_TYPE_BY_KEY, async (c) => {
      const auth = requireOwner(c.get("auth"));
      const body = await parseJsonBody(c, ConceptTypeUpdateRequestSchema);
      return c.json(await conceptTypes.updateConceptType(c.req.param("key"), body, auth), 200);
    })
    .delete(API_PATHS.ONTOLOGY_CONCEPT_TYPE_BY_KEY, async (c) => {
      const auth = requireOwner(c.get("auth"));
      return c.json(await conceptTypes.removeConceptType(c.req.param("key"), auth), 200);
    });
}
