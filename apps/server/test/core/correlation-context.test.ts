import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createErrorEnvelope } from "@cheeses/shared";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import {
  createRequestContextMiddleware,
  finalizeErrorEnvelope,
} from "../../src/boot/request-context-middleware.js";
import { AuditChainManager } from "../../src/core/audit-chain.js";
import { CollabSqliteEngine } from "../../src/core/collab-sqlite-ops.js";
import {
  getCorrelationContext,
  newCorrelationId,
  newRequestId,
  runWithCorrelationContext,
  sanitizeRequestId,
  withCorrelationSummary,
} from "../../src/core/correlation-context.js";
import { createCheesesLogger } from "../../src/core/logger.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * 关联 ID 透传与审计单测（v2.1 M19 / ARE `CORRELATION` / `ADR-099`，契约 `07 §2.5`）：
 * - `X-Request-Id` 卫生化（合法回显 / 非法自生 `req_<uuid>`）与上下文贯穿；
 * - pino `mixin` 随每条日志绑定 `request_id / correlation_id`，上下文外零字段；
 * - 错误信封出口附 `request_id`（与响应头同值）；
 * - 哈希审计链 `corr=` 约定（`detail_summary` 前缀，零 DDL）与链校验一致；
 * - `ai_audit_logs` 显式关联 ID 优先、上下文回退，可按关联 ID 过滤查询。
 * 全部夹具跑 `os.tmpdir()`。
 */

const openStores: SqliteFtsReadModelStore[] = [];
const openCollabs: CollabSqliteEngine[] = [];
const tmpDirs: string[] = [];

afterEach(() => {
  for (const store of openStores.splice(0)) {
    store.close();
  }
  for (const collab of openCollabs.splice(0)) {
    collab.close();
  }
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-correlation-"));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

function buildProbeApp() {
  const app = new Hono();
  app.use("*", createRequestContextMiddleware());
  app.get("/probe", (c) =>
    c.json({
      requestId: getCorrelationContext()?.requestId ?? null,
      correlationId: getCorrelationContext()?.correlationId ?? null,
    }),
  );
  app.get("/boom", () => {
    throw new Error("模拟内部错误");
  });
  app.onError((_err, c) =>
    c.json(finalizeErrorEnvelope(createErrorEnvelope("INTERNAL_ERROR", "服务器内部错误。")), 500),
  );
  return app;
}

describe("关联 ID 透传与审计（契约 07 §2.5）", () => {
  it("X-Request-Id 合法回显、非法/缺失自生 req_<uuid>，上下文贯穿路由", async () => {
    const app = buildProbeApp();

    const echoed = await app.request("/probe", { headers: { "X-Request-Id": "abc-123_XYZ" } });
    expect(echoed.headers.get("X-Request-Id")).toBe("abc-123_XYZ");
    const echoedBody = (await echoed.json()) as { requestId: string; correlationId: string };
    expect(echoedBody.requestId).toBe("abc-123_XYZ");
    expect(echoedBody.correlationId).toBe("abc-123_XYZ");

    const generated = await app.request("/probe");
    const generatedId = generated.headers.get("X-Request-Id") ?? "";
    expect(generatedId).toMatch(/^req_[0-9a-f-]{36}$/);
    const generatedBody = (await generated.json()) as { requestId: string };
    expect(generatedBody.requestId).toBe(generatedId);

    const injected = await app.request("/probe", { headers: { "X-Request-Id": "../evil id" } });
    const injectedId = injected.headers.get("X-Request-Id") ?? "";
    expect(injectedId).toMatch(/^req_[0-9a-f-]{36}$/);
    expect(injectedId).not.toContain("../");
  });

  it("错误信封附 request_id 且与 X-Request-Id 响应头同值", async () => {
    const app = buildProbeApp();
    const response = await app.request("/boom", { headers: { "X-Request-Id": "req-err-case" } });
    expect(response.status).toBe(500);
    expect(response.headers.get("X-Request-Id")).toBe("req-err-case");
    const body = (await response.json()) as {
      error: { code: string; request_id?: string };
    };
    expect(body.error.code).toBe("INTERNAL_ERROR");
    expect(body.error.request_id).toBe("req-err-case");
  });

  it("pino mixin 在上下文内绑定 request_id / correlation_id，上下文外零字段", () => {
    const chunks: string[] = [];
    const destination = { write: (chunk: string) => void chunks.push(chunk) };
    const logger = createCheesesLogger(destination as never, "info");

    runWithCorrelationContext({ requestId: "req-log-1", correlationId: "corr-log-1" }, () =>
      logger.info({ msg: "上下文内日志" }),
    );
    logger.info({ msg: "上下文外日志" });

    const inside = chunks.find((chunk) => chunk.includes("上下文内日志")) ?? "";
    expect(inside).toContain('"request_id":"req-log-1"');
    expect(inside).toContain('"correlation_id":"corr-log-1"');
    const outside = chunks.find((chunk) => chunk.includes("上下文外日志")) ?? "";
    expect(outside).not.toContain("request_id");
    expect(outside).not.toContain("correlation_id");
  });

  it("finalizeErrorEnvelope 幂等且不覆盖既有 request_id", () => {
    const bare = createErrorEnvelope("VALIDATION_ERROR", "参数非法");
    const withId = finalizeErrorEnvelope(bare);
    expect(withId.error.request_id).toBeUndefined(); // 上下文外不产字段
    const filled = runWithCorrelationContext(
      { requestId: newRequestId(), correlationId: newCorrelationId() },
      () => finalizeErrorEnvelope(bare),
    );
    expect(filled.error.request_id).toMatch(/^req_/);
    const preTagged = runWithCorrelationContext(
      { requestId: "req-keep", correlationId: "corr-keep" },
      () =>
        finalizeErrorEnvelope(
          createErrorEnvelope("VALIDATION_ERROR", "参数非法", { requestId: "req-explicit" }),
        ),
    );
    expect(preTagged.error.request_id).toBe("req-explicit");
  });

  it("哈希审计链 corr= 前缀约定：上下文内前缀入链、上下文外零前缀，链校验一致", () => {
    const vault = makeVault();
    const collab = CollabSqliteEngine.open(vault);
    openCollabs.push(collab);
    const auditChain = new AuditChainManager(vault, collab);

    runWithCorrelationContext({ requestId: "req-audit", correlationId: "corr-audit" }, () =>
      auditChain.appendAndFlush({
        actorUserId: "u-1",
        actorRole: "owner",
        actionId: "concept.update",
        riskTier: "L3",
        targetRef: "concept:c-1",
        outcome: "ok",
        detailSummary: "受控写动作",
      }),
    );
    auditChain.appendAndFlush({
      actorUserId: "u-1",
      actorRole: "owner",
      actionId: "concept.update",
      riskTier: "L3",
      targetRef: "concept:c-2",
      outcome: "ok",
      detailSummary: "无上下文动作",
    });

    const summaries = (
      collab.db
        .prepare("SELECT detail_summary FROM hash_audit_entries ORDER BY seq ASC")
        .all() as Array<{ detail_summary: string }>
    ).map((row) => row.detail_summary);
    expect(summaries[0]).toContain("corr=corr-audit");
    expect(summaries[0]).toContain("受控写动作");
    expect(summaries[1]).not.toContain("corr=");
    expect(auditChain.verifyChain().valid).toBe(true);
    expect(withCorrelationSummary("已带 corr=x 的摘要")).toBe("已带 corr=x 的摘要");
  });

  it("ai_audit_logs：显式关联 ID 优先、上下文回退，可按关联 ID 过滤查询", () => {
    const vault = makeVault();
    const store = new SqliteFtsReadModelStore(vault);
    openStores.push(store);
    const baseEntry = {
      category: "llm_call" as const,
      operation: "discovery",
      actor: "LocalOwner" as const,
      provider: "api.example",
      request_model: "",
      response_model: "",
      input_tokens: null,
      output_tokens: null,
      finish_reason: "",
      status: "ok" as const,
      ref_ids: [],
      detail_summary: "",
      duration_ms: 0,
    };

    store.appendAiAuditLog({ ...baseEntry, correlation_id: "corr-explicit" });
    runWithCorrelationContext({ requestId: newRequestId(), correlationId: "corr-inherited" }, () =>
      store.appendAiAuditLog({ ...baseEntry }),
    );
    store.appendAiAuditLog({ ...baseEntry });

    const explicit = store.listRecentAuditLogs(50, "corr-explicit");
    expect(explicit).toHaveLength(1);
    expect(explicit[0]?.correlation_id).toBe("corr-explicit");
    const inherited = store.listRecentAuditLogs(50, "corr-inherited");
    expect(inherited).toHaveLength(1);
    const untagged = store.listRecentAuditLogs(50).filter((row) => row.correlation_id === "");
    expect(untagged).toHaveLength(1);
  });

  it("ID 生成器与卫生化基元", () => {
    expect(newRequestId()).toMatch(/^req_[0-9a-f-]{36}$/);
    expect(newCorrelationId()).toMatch(/^corr_[0-9a-f-]{36}$/);
    expect(sanitizeRequestId("plain-id.1")).toBe("plain-id.1");
    expect(sanitizeRequestId("  spaced  ")).toBe("spaced");
    expect(sanitizeRequestId("含 中文")).toBeUndefined();
    expect(sanitizeRequestId("../traversal")).toBeUndefined();
    expect(sanitizeRequestId("x".repeat(65))).toBeUndefined();
    expect(sanitizeRequestId(undefined)).toBeUndefined();
  });
});
