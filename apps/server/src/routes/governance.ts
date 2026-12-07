import {
  API_PATHS,
  CreateChangeProposalRequestSchema,
  ListProposalsQuerySchema,
  ReviewProposalRequestSchema,
} from "@cheeses/shared";
import { type Context, Hono } from "hono";
import type { ChangeProposalService, TriageQueueService } from "../domains/governance/index.js";
import { type AppEnv, parseJsonBody, parseQuery } from "./helpers.js";
import { requireLocalOwner } from "./middleware/auth.js";

async function parseOptionalReviewBody(c: Context<AppEnv>) {
  const rawText = await c.req.text();
  if (!rawText.trim()) {
    return ReviewProposalRequestSchema.parse({});
  }
  return ReviewProposalRequestSchema.parse(JSON.parse(rawText));
}

export function createGovernanceRoutes(
  triageQueue: TriageQueueService,
  proposals: ChangeProposalService,
) {
  return new Hono<AppEnv>()
    .get(API_PATHS.GOVERNANCE_PROPOSALS, (c) => {
      const query = parseQuery(c, ListProposalsQuerySchema);
      const result = triageQueue.listProposals(c.get("auth"), query);
      return c.json(result, 200);
    })
    .get(API_PATHS.GOVERNANCE_PROPOSAL_BY_ID, (c) => {
      const proposal = triageQueue.getProposalById(c.get("auth"), c.req.param("id"));
      return c.json({ proposal }, 200);
    })
    .post(API_PATHS.GOVERNANCE_PROPOSALS, async (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const body = await parseJsonBody(c, CreateChangeProposalRequestSchema);
      const proposal = proposals.createProposal(body, auth);
      return c.json({ proposal }, 200);
    })
    .post(API_PATHS.GOVERNANCE_PROPOSAL_APPROVE, async (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const id = c.req.param("id");
      const body = await parseOptionalReviewBody(c);
      const result = await proposals.approveProposal(id, body, auth);
      return c.json(result, 200);
    })
    .post(API_PATHS.GOVERNANCE_PROPOSAL_REJECT, async (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const id = c.req.param("id");
      const body = await parseOptionalReviewBody(c);
      const result = proposals.rejectProposal(id, body, auth);
      return c.json(result, 200);
    })
    .post(API_PATHS.GOVERNANCE_PROPOSAL_WITHDRAW, async (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const id = c.req.param("id");
      const body = await parseOptionalReviewBody(c);
      const result = proposals.withdrawProposal(id, body, auth);
      return c.json(result, 200);
    });
}
