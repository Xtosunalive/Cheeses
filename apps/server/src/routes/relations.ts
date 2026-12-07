import {
  API_PATHS,
  CreateRelationRequestSchema,
  PendingRelationConfirmRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { ProposalService } from "../domains/ontology/proposal-service.js";
import type { OntologyService } from "../domains/ontology/service.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";
import { requireLocalOwner } from "./middleware/auth.js";

export function createRelationRoutes(ontology: OntologyService, proposals: ProposalService) {
  return (
    new Hono<AppEnv>()
      .get(API_PATHS.RELATIONS_PENDING, (c) => {
        const result = proposals.listPendingRelations(c.get("auth"));
        return c.json(result, 200);
      })
      .post(API_PATHS.RELATIONS, async (c) => {
        const body = await parseJsonBody(c, CreateRelationRequestSchema);
        const result = await ontology.createRelation(body, c.get("auth"));
        return c.json(result, 200);
      })
      .delete(API_PATHS.RELATION_BY_ID, async (c) => {
        const id = c.req.param("id");
        const result = await ontology.deleteRelation(id, c.get("auth"));
        return c.json(result, 200);
      })
      // M9（契约 07 §2.1）：AI 候选关系仅挂概念详情待审区；确认走 VAL-04/VAL-02，
      // 忽略写 decisions.yaml 关系永久驳回指纹（永不复活）。
      .post(API_PATHS.RELATION_PENDING_CONFIRM, async (c) => {
        const id = c.req.param("id");
        const body = await parseJsonBody(c, PendingRelationConfirmRequestSchema);
        const result = await proposals.confirmPendingRelation(
          id,
          body,
          requireLocalOwner(c.get("auth")),
        );
        return c.json(result, 200);
      })
      .post(API_PATHS.RELATION_PENDING_REJECT, async (c) => {
        const id = c.req.param("id");
        const result = await proposals.rejectPendingRelation(id, requireLocalOwner(c.get("auth")));
        return c.json(result, 200);
      })
  );
}
