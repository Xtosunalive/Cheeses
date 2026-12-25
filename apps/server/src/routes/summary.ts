import {
  API_PATHS,
  DocumentSummaryAtLineQuerySchema,
  PassageSummaryQuerySchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { SummaryProjectionService } from "../domains/summary/index.js";
import type { AppEnv } from "./helpers.js";

/**
 * 原段 L0/L1/L2 上下文分层摘要只读薄路由（v3.10 W1 / ≤ 35 行）。
 */
export function createSummaryRoutes(projection: SummaryProjectionService): Hono<AppEnv> {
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

  return router;
}
