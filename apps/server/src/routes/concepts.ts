import {
  API_PATHS,
  BatchPendingKeysRequestSchema,
  ClusterAcceptRequestSchema,
  ConfirmConceptRequestSchema,
  CreateConceptRequestSchema,
  ListConceptsQuerySchema,
  RejectConceptRequestSchema,
  StashPendingConceptRequestSchema,
  UpdateConceptRequestSchema,
  WikiApplyRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { ActivityService, TalosGovernanceGate } from "../domains/governance/index.js";
import type { ProposalService } from "../domains/ontology/proposal-service.js";
import type { OntologyService } from "../domains/ontology/service.js";
import type { SearchService } from "../domains/search/service.js";
import { type AppEnv, parseJsonBody, parseQuery } from "./helpers.js";
import { requireLocalOwner } from "./middleware/auth.js";

export function createConceptRoutes(
  ontology: OntologyService,
  search: SearchService,
  proposals: ProposalService,
  activity: ActivityService,
  talos?: TalosGovernanceGate,
) {
  // NOTE: Static / specific routes (`/pending/:pending_key`, `/confirm`, `/reject`,
  // `/:id/wakeup`, `/:id/wiki-apply`, `/:id/observability`, `/:id/activity`) MUST be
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
      const result = await proposals.stashPendingConcept(body, requireLocalOwner(c.get("auth")));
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
      const result = await proposals.batchConfirmPendingConcepts(
        body,
        requireLocalOwner(c.get("auth")),
      );
      return c.json(result, 200);
    })
    .post(API_PATHS.CONCEPTS_BATCH_REJECT, async (c) => {
      const body = await parseJsonBody(c, BatchPendingKeysRequestSchema);
      const result = await proposals.batchRejectPendingConcepts(
        body,
        requireLocalOwner(c.get("auth")),
      );
      return c.json(result, 200);
    })
    .post(API_PATHS.CONCEPT_CLUSTER_ACCEPT, async (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const clusterId = c.req.param("cluster_id");
      const body = await parseJsonBody(c, ClusterAcceptRequestSchema);
      const gate = talos?.gateClusterAccept(clusterId, body, auth);
      if (gate?.queued) return c.json(gate, 202);
      const result = await proposals.acceptCluster(clusterId, body, auth);
      return c.json(result, 200);
    })
    .post(API_PATHS.CONCEPT_CLUSTER_SPLIT, async (c) => {
      const clusterId = c.req.param("cluster_id");
      const result = await proposals.splitCluster(clusterId, requireLocalOwner(c.get("auth")));
      return c.json(result, 200);
    })
    .post(API_PATHS.CONCEPT_WIKI_APPLY, async (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const id = c.req.param("id");
      const body = await parseJsonBody(c, WikiApplyRequestSchema);
      const gate = talos?.gateWikiApply(id, body, auth);
      if (gate?.queued) return c.json(gate, 202);
      const result = await ontology.applyWikiDraft(id, body, auth);
      return c.json(result, 200);
    })
    .get(API_PATHS.CONCEPT_WAKEUP, (c) => {
      const id = c.req.param("id");
      const result = search.wakeup(id, c.get("auth"));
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
