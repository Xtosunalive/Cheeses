import { API_PATHS, AuditLogsResponseSchema } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * v2.1 M19 关联 ID 贯通 API 级测试（ARE `CORRELATION` / ADR-099，契约 07 §2.4/§2.5）：
 * - 请求头 `X-Request-Id` 原样回传响应头；统一错误信封附同值 `request_id`；
 * - HTTP 请求触发的 `ai_audit_logs` 落该请求关联 ID（中间件 ALS 贯穿 + 存储层回退）；
 * - `GET /api/audit/logs?correlation_id=` 只返回该链条目且条目随带 `correlation_id`
 *  （sync 来源无关联列，过滤时整源排除）；无过滤时 sync 条目不带 `correlation_id`。
 * 全程 `os.tmpdir()` 隔离 vault + 无端口 `app.request`。
 */

async function jsonRequest(
  app: ReturnType<typeof createApp>["app"],
  method: string,
  urlPath: string,
  headers?: Record<string, string>,
  body?: unknown,
): Promise<{ status: number; headers: Headers; json: unknown }> {
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    init.headers = { ...init.headers, "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await app.request(urlPath, init);
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    json: text.length > 0 ? JSON.parse(text) : null,
  };
}

describe("v2.1 M19: 关联 ID 贯通与审计串联查询（契约 07 §2.5）", () => {
  it("X-Request-Id 回传 + 错误信封 request_id + correlation_id 串联查询只返回该链条目", async () => {
    const vault = createTempVault("cheeses-m19-corr-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();

    try {
      // 1) 显式 X-Request-Id 请求：写一条 mcp_query 审计（check_answerable 试测框）。
      const chainRes = await jsonRequest(
        app,
        "POST",
        API_PATHS.MCP_CHECK_ANSWERABLE,
        {
          "x-request-id": "req-test-1",
        },
        { question: "测试问句" },
      );
      expect(chainRes.status).toBe(200);
      expect(chainRes.headers.get("x-request-id")).toBe("req-test-1");

      // 2) 未带请求头的请求：自生 request_id（另一条关联链）。
      const otherRes = await jsonRequest(app, "POST", API_PATHS.MCP_CHECK_ANSWERABLE, undefined, {
        question: "另一条链",
      });
      expect(otherRes.status).toBe(200);
      const otherRequestId = otherRes.headers.get("x-request-id") ?? "";
      expect(otherRequestId).toMatch(/^req_/);
      expect(otherRequestId).not.toBe("req-test-1");

      // 3) 串联查询：只返回 req-test-1 链条目，且每条随带 correlation_id。
      const filtered = AuditLogsResponseSchema.parse(
        (await jsonRequest(app, "GET", `${API_PATHS.AUDIT_LOGS}?correlation_id=req-test-1`)).json,
      );
      expect(filtered.total).toBe(1);
      expect(filtered.items).toHaveLength(1);
      const chainItem = filtered.items[0]!;
      expect(chainItem.source).toBe("ai");
      expect(chainItem.category).toBe("mcp_query");
      expect(chainItem.operation).toBe("check_answerable");
      expect(chainItem.correlation_id).toBe("req-test-1");

      // 4) 无过滤查询：sync 条目不带 correlation_id，ai 条目随带非空 correlation_id。
      const all = AuditLogsResponseSchema.parse(
        (await jsonRequest(app, "GET", `${API_PATHS.AUDIT_LOGS}?limit=50`)).json,
      );
      expect(all.items.length).toBeGreaterThanOrEqual(2);
      for (const item of all.items) {
        if (item.source === "sync") {
          expect(item.correlation_id).toBeUndefined();
        } else {
          expect(item.correlation_id).toBeTruthy();
        }
      }
      expect(all.items.some((item) => item.category === "sync")).toBe(true);

      // 5) 错误信封 request_id：422 路径响应头与信封同值（契约 07 §2.4）。
      const badRes = await jsonRequest(app, "GET", `${API_PATHS.AUDIT_LOGS}?limit=500`, {
        "x-request-id": "req-err-1",
      });
      expect(badRes.status).toBe(422);
      expect(badRes.headers.get("x-request-id")).toBe("req-err-1");
      const errorBody = badRes.json as { error: { code: string; request_id?: string } };
      expect(errorBody.error.code).toBe("VALIDATION_ERROR");
      expect(errorBody.error.request_id).toBe("req-err-1");
    } finally {
      services.collab.close();
      if (services.store instanceof SqliteFtsReadModelStore) {
        services.store.close();
      }
    }
  });
});
