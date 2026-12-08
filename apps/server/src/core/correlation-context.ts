import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

/**
 * v2.1 M19 关联 ID 上下文（ARE `CORRELATION` / `ADR-099`，契约 `07 §2.5`）：
 * - `request_id`：HTTP 层收 `X-Request-Id`（缺失自生 `req_<uuid>`），贯穿该请求全部日志；
 * - `correlation_id`：关联链根（HTTP 请求即其 `request_id`）；后台任务（watcher 扫描、
 *   AI run 批次、生命周期清扫）经 `runWithCorrelationContext` 继承触发源关联链，
 *   使「一次前端操作 → 多条日志 / 多条审计」单键串联；
 * - 纯 Node 原生 `AsyncLocalStorage`，零新增外部依赖；MCP `stdio` / 后台任务挂载点
 *   在各自编排层（app 中间件见 `boot/request-context-middleware.ts`）。
 */

export interface CorrelationContext {
  readonly requestId: string;
  readonly correlationId: string;
}

const correlationStorage = new AsyncLocalStorage<CorrelationContext>();

export function newRequestId(): string {
  return `req_${randomUUID()}`;
}

export function newCorrelationId(): string {
  return `corr_${randomUUID()}`;
}

/**
 * `X-Request-Id` 回传值卫生化：仅放行 `[A-Za-z0-9_.-]{1,64}`（防日志注入与超长头），
 * 其余一律丢弃由服务端自生。
 */
export function sanitizeRequestId(raw: string | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }
  const trimmed = raw.trim();
  return /^[A-Za-z0-9_.-]{1,64}$/.test(trimmed) ? trimmed : undefined;
}

/** 在指定关联上下文内执行回调（HTTP 中间件与后台任务编排层的唯一挂载入口）。 */
export function runWithCorrelationContext<T>(context: CorrelationContext, fn: () => T): T {
  return correlationStorage.run(context, fn);
}

/** 取当前关联上下文；上下文外（如启动期/测试直调）返回 `undefined`。 */
export function getCorrelationContext(): CorrelationContext | undefined {
  return correlationStorage.getStore();
}

/**
 * pino `mixin` 绑定：上下文存在时随每条日志输出 `request_id / correlation_id`，
 * 业务函数零显式传参。键缺省时不产出字段（保持日志体干净）。
 */
export function correlationLogMixin(): Record<string, string> {
  const context = correlationStorage.getStore();
  if (!context) {
    return {};
  }
  const fields: Record<string, string> = {};
  if (context.requestId) {
    fields.request_id = context.requestId;
  }
  if (context.correlationId) {
    fields.correlation_id = context.correlationId;
  }
  return fields;
}

/**
 * 哈希审计链 `corr=` 约定（契约 `07 §2.5`：`hash_audit_entries` 零 DDL，关联 ID 按约定
 * 前缀写入既有 `detail_summary`）：上下文存在且摘要未带关联前缀时，
 * 返回 `corr=<correlation_id>；<原摘要>`；否则原样返回。
 */
export function withCorrelationSummary(detailSummary: string): string {
  const context = correlationStorage.getStore();
  if (!context?.correlationId || detailSummary.includes("corr=")) {
    return detailSummary;
  }
  return `corr=${context.correlationId}；${detailSummary}`;
}
