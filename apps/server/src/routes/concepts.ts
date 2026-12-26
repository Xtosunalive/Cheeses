import {
  API_PATHS,
  BatchPendingKeysRequestSchema,
  ConfirmConceptRequestSchema,
  CreateConceptRequestSchema,
  ListConceptsQuerySchema,
  RefreshConceptEvidenceRequestSchema,
  RejectConceptRequestSchema,
  StashPendingConceptRequestSchema,
  UpdateConceptRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { ActivityService, TalosGovernanceGate } from "../domains/governance/index.js";
import type { OntologyService } from "../domains/ontology/service.js";
import { type AppEnv, parseJsonBody, parseQuery } from "./helpers.js";
import { requireLocalOwner } from "./middleware/auth.js";

export function createConceptRoutes(
  ontology: OntologyService,
  activity: ActivityService,
  talos?: TalosGovernanceGate,
) {
  // NOTE: Static / specific routes (`/pending/:pending_key`, `/confirm`, `/reject`,
  // `/:id/wiki-apply`, `/:id/observability`, `/:id/activity`) MUST be
  // registered BEFORE `/:id` to prevent route shadowing.
  return new Hono<AppEnv>()
    .get(API_PATHS.CONCEPTS, (c) => {
      const query = parseQuery(c, ListConceptsQuerySchema);
      const result = ontology.listConcepts(query, c.get("auth"));
      return c.json(result, 200);
    })
    .post(API_PATHS.CONCEPTS, async (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const body = await parseJsonBody(c, CreateConceptRequestSchema);
      const gate = talos?.gateConceptCreate(body, auth);
      if (gate?.queued) return c.json(gate, 202);
      const result = await ontology.createConcept(body, auth);
      return c.json(result, 200);
    })
    .post(API_PATHS.CONCEPTS_PENDING, async (c) => {
      const body = await parseJsonBody(c, StashPendingConceptRequestSchema);
      const result = await ontology.stashPendingConcept(body, requireLocalOwner(c.get("auth")));
      return c.json(result, 200);
    })
    .get(API_PATHS.CONCEPT_PENDING_BY_KEY, (c) => {
      const pendingKey = c.req.param("pending_key");
      const result = ontology.getPendingConceptDetail(pendingKey, c.get("auth"));
      return c.json(result, 200);
    })
    .post(API_PATHS.CONCEPTS_CONFIRM, async (c) => {
      const body = await parseJsonBody(c, ConfirmConceptRequestSchema);
      const result = await ontology.confirmConcept(body, c.get("auth"));
      return c.json(result, 200);
    })
    .post(API_PATHS.CONCEPTS_REJECT, async (c) => {
      const body = await parseJsonBody(c, RejectConceptRequestSchema);
      const result = await ontology.rejectPendingConcept(body, c.get("auth"));
      return c.json(result, 200);
    })
    .post(API_PATHS.CONCEPTS_BATCH_CONFIRM, async (c) => {
      const body = await parseJsonBody(c, BatchPendingKeysRequestSchema);
      const result = await ontology.batchConfirmPendingConcepts(
        body,
        requireLocalOwner(c.get("auth")),
      );
      return c.json(result, 200);
    })
    .post(API_PATHS.CONCEPTS_BATCH_REJECT, async (c) => {
      const body = await parseJsonBody(c, BatchPendingKeysRequestSchema);
      const result = await ontology.batchRejectPendingConcepts(
        body,
        requireLocalOwner(c.get("auth")),
      );
      return c.json(result, 200);
    })
    .get(API_PATHS.CONCEPT_OBSERVABILITY, (c) => {
      const id = c.req.param("id");
      const result = ontology.getConceptObservability(id);
      return c.json(result, 200);
    })
    .get(API_PATHS.CONCEPT_ACTIVITY, (c) => {
      const id = c.req.param("id");
      const result = activity.getConceptActivity(id);
      return c.json(result, 200);
    })
    .post(API_PATHS.CONCEPT_EVIDENCE_REFRESH, async (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const id = c.req.param("id");
      const body = await parseJsonBody(c, RefreshConceptEvidenceRequestSchema);
      const result = await ontology.refreshConceptEvidence(id, body, auth);
      return c.json(result, 200);
    })
    .get(API_PATHS.CONCEPT_BY_ID, (c) => {
      const id = c.req.param("id");
      const result = ontology.getConceptDetail(id, c.get("auth"));
      return c.json(result, 200);
    })
    .patch(API_PATHS.CONCEPT_BY_ID, async (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const id = c.req.param("id");
      const body = await parseJsonBody(c, UpdateConceptRequestSchema);
      const gate = talos?.gateConceptUpdate(id, body, auth);
      if (gate?.queued) return c.json(gate, 202);
      const result = await ontology.updateConcept(id, body, auth);
      return c.json(result, 200);
    });
}
