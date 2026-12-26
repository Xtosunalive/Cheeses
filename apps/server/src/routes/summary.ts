import {
  API_PATHS,
  DocumentSummaryAtLineQuerySchema,
  GenerateDocumentSummaryAtLineRequestSchema,
  GeneratePassageSummaryRequestSchema,
  PassageSummaryQuerySchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { SummaryOnDemandService, SummaryProjectionService } from "../domains/summary/index.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";

/**
 * 原段 L0/L1/L2 上下文分层摘要与按需即时生成薄路由（v3.10 W1/W3 / ≤ 60 行）。
 */
export function createSummaryRoutes(
  projection: SummaryProjectionService,
  onDemand: SummaryOnDemandService,
): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.get(API_PATHS.PASSAGE_SUMMARY, (c) => {
    const auth = c.get("auth");
    const parsed = PassageSummaryQuerySchema.parse(c.req.query());
    return c.json(projection.getPassageSummary(c.req.param("id"), auth, parsed.detail_level));
  });

  router.get(API_PATHS.DOCUMENT_SUMMARY_AT_LINE, (c) => {
    const auth = c.get("auth");
    const parsed = DocumentSummaryAtLineQuerySchema.parse(c.req.query());
    return c.json(projection.getDocumentSummaryAtLine(c.req.param("id"), parsed.line, auth));
  });

  router.post(API_PATHS.PASSAGE_SUMMARY_GENERATE, async (c) => {
    const auth = c.get("auth");
    const body = await parseJsonBody(c, GeneratePassageSummaryRequestSchema, {
      allowEmptyBody: true,
    });
    const result = await onDemand.generatePassageSummary(c.req.param("id"), auth, {
      detailLevel: body.detail_level,
      force: body.force,
    });
    return c.json(result);
  });

  router.post(API_PATHS.DOCUMENT_SUMMARY_AT_LINE_GENERATE, async (c) => {
    const auth = c.get("auth");
    const body = await parseJsonBody(c, GenerateDocumentSummaryAtLineRequestSchema);
    const result = await onDemand.generateDocumentSummaryAtLine(
      c.req.param("id"),
      body.line,
      auth,
      { force: body.force },
    );
    return c.json(result);
  });

  return router;
}
