import {
  API_PATHS,
  CreateRelationRequestSchema,
  PendingRelationConfirmRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { TalosGovernanceGate } from "../domains/governance/index.js";
import type { ProposalService } from "../domains/ontology/proposal-service.js";
import type { OntologyService } from "../domains/ontology/service.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";
import { requireLocalOwner } from "./middleware/auth.js";

export function createRelationRoutes(
  ontology: OntologyService,
  proposals: ProposalService,
  talos?: TalosGovernanceGate,
) {
  return (
    new Hono<AppEnv>()
      .get(API_PATHS.RELATIONS_PENDING, (c) => {
        const result = proposals.listPendingRelations(c.get("auth"));
        return c.json(result, 200);
      })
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
      })
      // M9（契约 07 §2.1）：AI 候选关系仅挂概念详情待审区；确认走 VAL-04/VAL-02，
      // 忽略写 decisions.yaml 关系永久驳回指纹（永不复活）。
      .post(API_PATHS.RELATION_PENDING_CONFIRM, async (c) => {
        const auth = requireLocalOwner(c.get("auth"));
        const id = c.req.param("id");
        const body = await parseJsonBody(c, PendingRelationConfirmRequestSchema);
        const gate = talos?.gatePendingRelationAction(
          id,
          "relation.confirm_pending",
          body as unknown as Record<string, unknown>,
          auth,
        );
        if (gate?.queued) return c.json(gate, 202);
        const result = await proposals.confirmPendingRelation(id, body, auth);
        return c.json(result, 200);
      })
      .post(API_PATHS.RELATION_PENDING_REJECT, async (c) => {
        const auth = requireLocalOwner(c.get("auth"));
        const id = c.req.param("id");
        const gate = talos?.gatePendingRelationAction(id, "relation.reject_pending", {}, auth);
        if (gate?.queued) return c.json(gate, 202);
        const result = await proposals.rejectPendingRelation(id, auth);
        return c.json(result, 200);
      })
  );
}
