import {
  API_PATHS,
  AliasGlossaryEntryUpdateRequestSchema,
  AliasGlossaryEntryUpsertRequestSchema,
  ConceptTypeUpdateRequestSchema,
  ConceptTypeUpsertRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { AliasGlossaryService, ConceptTypesService } from "../domains/ontology/index.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";
import { requireOwner } from "./middleware/auth.js";

/**
 * v3.0 M24 概念类型 + v3.1 M25 别名词典路由（VAL-13 / VAL-17，契约 07）：`GET` 任意
 * 已认证身份可读；`POST/PUT/DELETE` 仅限 Owner（路由级 `requireOwner` 先拦 403，域服务内
 * belt-and-braces 复检）。写响应回写后全量注册表/词典（前端免二次拉取）；Rule 8b-1：写动作
 * 一律经域门面发起，零直引 core/store；Rule 9：全局 AuthStack 先行，未认证统一 401。
 * 路径 canonical 由 Hono 自动 `tryDecodeURIComponent`（与 `encodeURIComponent` 的 URL
 * 写法一一对应），服务层再 trim 归一。
 */
export function createOntologyRoutes(
  conceptTypes: ConceptTypesService,
  aliasGlossary: AliasGlossaryService,
) {
  return (
    new Hono<AppEnv>()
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
      })
      // --- v3.1 M25 全局别名词典（ADR-104 / VAL-17；镜像 concept-types 四路） ---
      .get(API_PATHS.ONTOLOGY_ALIAS_GLOSSARY, (c) => {
        return c.json(aliasGlossary.listAliasGlossary(), 200);
      })
      .post(API_PATHS.ONTOLOGY_ALIAS_GLOSSARY, async (c) => {
        const auth = requireOwner(c.get("auth"));
        const body = await parseJsonBody(c, AliasGlossaryEntryUpsertRequestSchema);
        return c.json(await aliasGlossary.upsertAliasGlossaryEntry(body, auth), 200);
      })
      .put(API_PATHS.ONTOLOGY_ALIAS_GLOSSARY_BY_CANONICAL, async (c) => {
        const auth = requireOwner(c.get("auth"));
        const body = await parseJsonBody(c, AliasGlossaryEntryUpdateRequestSchema);
        return c.json(
          await aliasGlossary.updateAliasGlossaryEntry(c.req.param("canonical"), body, auth),
          200,
        );
      })
      .delete(API_PATHS.ONTOLOGY_ALIAS_GLOSSARY_BY_CANONICAL, async (c) => {
        const auth = requireOwner(c.get("auth"));
        return c.json(
          await aliasGlossary.removeAliasGlossaryEntry(c.req.param("canonical"), auth),
          200,
        );
      })
  );
}
