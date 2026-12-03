import {
  API_PATHS,
  ConfirmConceptRequestSchema,
  CreateConceptRequestSchema,
  ListConceptsQuerySchema,
  RejectConceptRequestSchema,
  UpdateConceptRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { OntologyService } from "../domains/ontology/service.js";
import type { SearchService } from "../domains/search/service.js";
import { type AppEnv, parseJsonBody, parseQuery } from "./helpers.js";

export function createConceptRoutes(ontology: OntologyService, search: SearchService) {
  // NOTE: Static / specific routes (`/pending/:pending_key`, `/confirm`, `/reject`,
  // `/:id/wakeup`) MUST be registered BEFORE `/:id` to prevent route shadowing.
  return new Hono<AppEnv>()
    .get(API_PATHS.CONCEPTS, (c) => {
      const query = parseQuery(c, ListConceptsQuerySchema);
      const result = ontology.listConcepts(query);
      return c.json(result, 200);
    })
    .post(API_PATHS.CONCEPTS, async (c) => {
      const body = await parseJsonBody(c, CreateConceptRequestSchema);
      const result = await ontology.createConcept(body);
      return c.json(result, 200);
    })
    .get(API_PATHS.CONCEPT_PENDING_BY_KEY, (c) => {
      const pendingKey = c.req.param("pending_key");
      const result = ontology.getPendingConceptDetail(pendingKey);
      return c.json(result, 200);
    })
    .post(API_PATHS.CONCEPTS_CONFIRM, async (c) => {
      const body = await parseJsonBody(c, ConfirmConceptRequestSchema);
      const result = await ontology.confirmConcept(body);
      return c.json(result, 200);
    })
    .post(API_PATHS.CONCEPTS_REJECT, async (c) => {
      const body = await parseJsonBody(c, RejectConceptRequestSchema);
      const result = await ontology.rejectPendingConcept(body);
      return c.json(result, 200);
    })
    .get(API_PATHS.CONCEPT_WAKEUP, (c) => {
      const id = c.req.param("id");
      const result = search.wakeup(id);
      return c.json(result, 200);
    })
    .get(API_PATHS.CONCEPT_BY_ID, (c) => {
      const id = c.req.param("id");
      const result = ontology.getConceptDetail(id);
      return c.json(result, 200);
    })
    .patch(API_PATHS.CONCEPT_BY_ID, async (c) => {
      const id = c.req.param("id");
      const body = await parseJsonBody(c, UpdateConceptRequestSchema);
      const result = await ontology.updateConcept(id, body);
      return c.json(result, 200);
    });
}
