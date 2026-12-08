import type { ApiErrorEnvelope } from "@cheeses/shared";
import type { MiddlewareHandler } from "hono";
import {
  getCorrelationContext,
  newRequestId,
  runWithCorrelationContext,
  sanitizeRequestId,
} from "../core/correlation-context.js";

/**
 * v2.1 M19 HTTP 请求上下文中间件（ARE `CORRELATION` / `ADR-099`，契约 `07 §2.5`）：
 * - 收 `X-Request-Id`（非法/缺失自生 `req_<uuid>`）并原样回传响应头；
 * - `correlation_id` = 该请求的 `request_id`（HTTP 是关联链的触发源根）；
 * - 下游处理器（含 onError）均在 `AsyncLocalStorage` 上下文内执行，
 *   pino 经 `correlationLogMixin` 自动绑定、错误信封经 `finalizeErrorEnvelope` 附 `request_id`。
 */
export function createRequestContextMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    const requestId = sanitizeRequestId(c.req.header("X-Request-Id")) ?? newRequestId();
    c.header("X-Request-Id", requestId);
    await runWithCorrelationContext({ requestId, correlationId: requestId }, next);
  };
}

/**
 * 统一错误信封出口：附当前请求的 `request_id`（契约 `07 §2.4/§2.5` 可选字段，
 * 与 `X-Request-Id` 响应头同值）；上下文外（理论不可达）原样返回。
 */
export function finalizeErrorEnvelope(envelope: ApiErrorEnvelope): ApiErrorEnvelope {
  const requestId = getCorrelationContext()?.requestId;
  if (!requestId || envelope.error.request_id) {
    return envelope;
  }
  return { ...envelope, error: { ...envelope.error, request_id: requestId } };
}
