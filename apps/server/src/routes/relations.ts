import { API_PATHS, CreateRelationRequestSchema } from "@cheeses/shared";
import { Hono } from "hono";
import type { OntologyService } from "../domains/ontology/service.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";

export function createRelationRoutes(ontology: OntologyService) {
  return new Hono<AppEnv>()
    .post(API_PATHS.RELATIONS, async (c) => {
      const body = await parseJsonBody(c, CreateRelationRequestSchema);
      const result = await ontology.createRelation(body);
      return c.json(result, 200);
    })
    .delete(API_PATHS.RELATION_BY_ID, async (c) => {
      const id = c.req.param("id");
      const result = await ontology.deleteRelation(id);
      return c.json(result, 200);
    });
}
