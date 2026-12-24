import { API_PATHS, CreateRelationRequestSchema } from "@cheeses/shared";
import { Hono } from "hono";
import type { TalosGovernanceGate } from "../domains/governance/index.js";
import type { OntologyService } from "../domains/ontology/service.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";
import { requireLocalOwner } from "./middleware/auth.js";

export function createRelationRoutes(ontology: OntologyService, talos?: TalosGovernanceGate) {
  return new Hono<AppEnv>()
    .post(API_PATHS.RELATIONS, async (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const body = await parseJsonBody(c, CreateRelationRequestSchema);
      const gate = talos?.gateRelationCreate(body, auth);
      if (gate?.queued) return c.json(gate, 202);
      const result = await ontology.createRelation(body, auth);
      return c.json(result, 200);
    })
    .delete(API_PATHS.RELATION_BY_ID, async (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const id = c.req.param("id");
      const gate = talos?.gateRelationDelete(id, auth);
      if (gate?.queued) return c.json(gate, 202);
      const result = await ontology.deleteRelation(id, auth);
      return c.json(result, 200);
    });
}
