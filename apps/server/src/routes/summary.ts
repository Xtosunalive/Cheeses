import {
  API_PATHS,
  CheesesError,
  DocumentSummaryAtLineQuerySchema,
  EnableSummaryConsentRequestSchema,
  PassageSummaryQuerySchema,
  TriggerSummaryQueueRequestSchema,
} from "@cheeses/shared";
import { type Context, Hono } from "hono";
import type { z } from "zod";
import type {
  SummaryConsentService,
  SummaryProjectionService,
  SummaryQueueService,
} from "../domains/summary/index.js";
import type { AppEnv } from "./helpers.js";
import { requireOwner } from "./middleware/auth.js";

async function parseOptionalJsonBody<T>(c: Context<AppEnv>, schema: z.ZodType<T>): Promise<T> {
  const rawText = await c.req.text();
  if (rawText.trim().length === 0) {
    return schema.parse({});
  }
  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch {
    throw new CheesesError(422, "VALIDATION_ERROR", "请求体必须是合法的 JSON 格式。", {
      remediation: "请确认请求头包含 Content-Type: application/json 且请求体为有效 JSON。",
    });
  }
  return schema.parse(raw);
}

/**
 * 原段 L0/L1/L2 上下文分层摘要、后台增量许可与队列控制薄路由（v3.8 W3 / ≤ 120 行）。
 */
export function createSummaryRoutes(
  projection: SummaryProjectionService,
  consent: SummaryConsentService,
  queue: SummaryQueueService,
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

  router.get(API_PATHS.SETTINGS_SUMMARY_CONSENT, (c) => {
    requireOwner(c.get("auth"));
    return c.json(consent.getView());
  });

  router.post(API_PATHS.SETTINGS_SUMMARY_CONSENT_ENABLE, async (c) => {
    const auth = requireOwner(c.get("auth"));
    const body = await parseOptionalJsonBody(c, EnableSummaryConsentRequestSchema);
    return c.json(consent.enable(auth, body));
  });

  router.post(API_PATHS.SETTINGS_SUMMARY_CONSENT_DISABLE, (c) => {
    requireOwner(c.get("auth"));
    const view = consent.disable();
    queue.clearAllSummaries();
    return c.json(view);
  });

  router.get(API_PATHS.SUMMARY_QUEUE_STATUS, (c) => {
    requireOwner(c.get("auth"));
    return c.json(queue.getStatus());
  });

  router.post(API_PATHS.SUMMARY_QUEUE_RUN, async (c) => {
    requireOwner(c.get("auth"));
    const body = await parseOptionalJsonBody(c, TriggerSummaryQueueRequestSchema);
    return c.json(
      queue.triggerRun({
        documentIds: body.document_ids,
        triggerKind: "manual",
        forceRetryFailed: body.force_retry_failed,
      }),
    );
  });

  router.post(API_PATHS.SUMMARY_QUEUE_RETRY, async (c) => {
    requireOwner(c.get("auth"));
    const body = await parseOptionalJsonBody(c, TriggerSummaryQueueRequestSchema);
    return c.json(
      queue.triggerRun({
        documentIds: body.document_ids,
        triggerKind: "retry",
        forceRetryFailed: true,
      }),
    );
  });

  router.post(API_PATHS.SUMMARY_QUEUE_PAUSE, (c) => {
    requireOwner(c.get("auth"));
    return c.json(queue.pauseRun());
  });

  return router;
}
