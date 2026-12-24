import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import {
  API_PATHS,
  AiStatusResponseSchema,
  ApiErrorEnvelopeSchema,
  AuditLogsResponseSchema,
  SecuritySettingsResponseSchema,
  TestAiModelResponseSchema,
} from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

function closeStore(store: ReturnType<typeof createApp>["services"]["store"]): void {
  if (store instanceof SqliteFtsReadModelStore) {
    store.close();
  }
}

/**
 * M8 新路由契约测试（契约 07 §2.2，无端口 app.request + shared 严格 Schema）：
 * AI 状态/连通测试（本机 ephemeral 端点实测 + 未配置明确报错绝不回落）、
 * 本机安全设置（0600 配置读写、0 明文断言、非法正则 422）、统一审计流水归并。
 */

function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

async function jsonRequest(
  app: ReturnType<typeof createApp>["app"],
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await app.request(urlPath, init);
  return { status: res.status, json: await res.json() };
}

const MOCK_API_KEY = "sk-e2e-mirror-key-000000000000-DO-NOT-USE";
const MOCK_KEY_ENV_VAR = "CHEESES_MIRROR_MOCK_DISCOVERY_KEY";
const envTouched: string[] = [];

function setEnv(key: string, value: string): void {
  if (!envTouched.includes(key)) {
    envTouched.push(key);
  }
  process.env[key] = value;
}

async function startMockLlm(): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
  requests: Array<{ authorization: string; body: string }>;
}> {
  const requests: Array<{ authorization: string; body: string }> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      requests.push({
        authorization: req.headers.authorization ?? "",
        body: Buffer.concat(chunks).toString("utf8"),
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          model: "mirror-mock-model",
          choices: [
            { index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
    requests,
  };
}

const openMocks: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  for (const mock of openMocks.splice(0)) {
    await mock.close();
  }
  for (const key of envTouched.splice(0)) {
    delete process.env[key];
  }
});

describe("AI 状态与模型连通测试（契约 07 §2.2，AC-R8-02 / EC-12）", () => {
  it("GET AI 状态：三槽位严格契约 + 0 明文密钥 + last_run 诚实 null", async () => {
    const vault = createTempVault("cheeses-api-ai-status-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();

    const res = await jsonRequest(app, "GET", API_PATHS.AI_STATUS);
    expect(res.status).toBe(200);
    const status = AiStatusResponseSchema.parse(res.json);
    expect(status.models).toHaveLength(4);
    expect(status.last_run).toBeNull();
    expect(status.pending_delta_docs_count).toBe(0);
    expect(JSON.stringify(status)).not.toContain("sk-");
    closeStore(services.store);
  });

  it("POST 模型连通测试：本机 ephemeral 端点 ok:true 且真实携带 Bearer 出网；0 明文回显", async () => {
    const vault = createTempVault("cheeses-api-ai-test-");
    const mock = await startMockLlm();
    openMocks.push(mock);
    setEnv("CHEESES_AI_DISCOVERY_BASE_URL", mock.baseUrl);
    setEnv("CHEESES_AI_DISCOVERY_MODEL", "mirror-mock-model");
    setEnv("CHEESES_AI_DISCOVERY_API_KEY_VAR", MOCK_KEY_ENV_VAR);
    setEnv(MOCK_KEY_ENV_VAR, MOCK_API_KEY);
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();

    const res = await jsonRequest(app, "POST", API_PATHS.AI_MODELS_TEST, { task: "discovery" });
    expect(res.status).toBe(200);
    const tested = TestAiModelResponseSchema.parse(res.json);
    expect(tested.ok).toBe(true);
    expect(tested.model).toBe("mirror-mock-model");
    expect(tested.provider).toBe(new URL(mock.baseUrl).host);
    expect(mock.requests).toHaveLength(1);
    expect(mock.requests[0]?.authorization).toBe(`Bearer ${MOCK_API_KEY}`);
    // 响应 0 明文密钥（UI/API 侧）
    expect(JSON.stringify(tested)).not.toContain(MOCK_API_KEY);

    // 连通测试写 llm_call 审计（不含正文与密钥）
    const logs = AuditLogsResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.AUDIT_LOGS}?category=llm_call`)).json,
    );
    expect(logs.items.some((i) => i.category === "llm_call" && i.operation === "discovery")).toBe(
      true,
    );
    expect(JSON.stringify(logs)).not.toContain(MOCK_API_KEY);
    closeStore(services.store);
  });

  it("POST 模型连通测试未配置：200 { ok:false } 明确报出缺失键位，绝不静默回落已配置槽位", async () => {
    const vault = createTempVault("cheeses-api-ai-unset-");
    const mock = await startMockLlm();
    openMocks.push(mock);
    setEnv("CHEESES_AI_DISCOVERY_BASE_URL", mock.baseUrl);
    setEnv("CHEESES_AI_DISCOVERY_MODEL", "mirror-mock-model");
    setEnv("CHEESES_AI_DISCOVERY_API_KEY_VAR", MOCK_KEY_ENV_VAR);
    setEnv(MOCK_KEY_ENV_VAR, MOCK_API_KEY);
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();

    const requestsBefore = mock.requests.length;
    const res = await jsonRequest(app, "POST", API_PATHS.AI_MODELS_TEST, { task: "wiki" });
    expect(res.status).toBe(200);
    const tested = TestAiModelResponseSchema.parse(res.json);
    expect(tested.ok).toBe(false);
    expect(tested.error ?? "").toContain("CHEESES_AI_WIKI_BASE_URL");
    expect(mock.requests.length).toBe(requestsBefore); // 未配置严禁出网回落
    closeStore(services.store);
  });
});

describe("本机安全设置与统一审计流水（契约 07 §2.2，AC-R8-03/04）", () => {
  it("GET 安全设置：严格契约 + MCP 令牌脱敏形态 + 0 明文令牌；0600 配置文件生成", async () => {
    const vault = createTempVault("cheeses-api-security-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();

    const res = await jsonRequest(app, "GET", API_PATHS.SETTINGS_SECURITY);
    expect(res.status).toBe(200);
    const security = SecuritySettingsResponseSchema.parse(res.json);
    expect(security.pii.enabled_for_cloud).toBe(true);
    expect(security.pii.mode).toBe("redact_and_restore");
    expect(security.mcp_token_masked).toMatch(/^[0-9a-f]{4}•{12}[0-9a-f]{4}$/);

    const securityPath = path.join(vault.realDir, ".cheeses/local-security.json");
    const rawToken = (
      JSON.parse(fs.readFileSync(securityPath, "utf8")) as { mcp_bearer_token: string }
    ).mcp_bearer_token;
    expect(rawToken).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(security)).not.toContain(rawToken); // 0 明文令牌
    if (process.platform !== "win32") {
      expect((fs.statSync(securityPath).mode & 0o777).toString(8)).toBe("600");
    }
    closeStore(services.store);
  });

  it("PATCH PII：总开关/模式/内置开关部分更新 + 白名单操作式写通道（追加去重/移除）", async () => {
    const vault = createTempVault("cheeses-api-pii-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();

    const switched = SecuritySettingsResponseSchema.parse(
      (await jsonRequest(app, "PATCH", API_PATHS.SETTINGS_PII, { mode: "skip_document" })).json,
    );
    expect(switched.pii.mode).toBe("skip_document");

    const builtinOff = SecuritySettingsResponseSchema.parse(
      (
        await jsonRequest(app, "PATCH", API_PATHS.SETTINGS_PII, {
          builtin_categories: { cn_phone: false },
        })
      ).json,
    );
    expect(builtinOff.pii.builtin_categories.cn_phone).toBe(false);
    expect(builtinOff.pii.builtin_categories.email).toBe(true); // 部分更新语义

    const added = SecuritySettingsResponseSchema.parse(
      (
        await jsonRequest(app, "PATCH", API_PATHS.SETTINGS_PII, {
          allowlist_add: ["demo@example.com", "demo@example.com", "keep@example.com"],
        })
      ).json,
    );
    expect(added.pii.allowlist).toEqual(["demo@example.com", "keep@example.com"]);

    const removed = SecuritySettingsResponseSchema.parse(
      (
        await jsonRequest(app, "PATCH", API_PATHS.SETTINGS_PII, {
          allowlist_remove: ["demo@example.com"],
        })
      ).json,
    );
    expect(removed.pii.allowlist).toEqual(["keep@example.com"]);
    closeStore(services.store);
  });

  it("个人信息项 CRUD：id 服务端生成、非法正则 422 PII_PATTERN_INVALID、未知 id 404", async () => {
    const vault = createTempVault("cheeses-api-pii-items-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();

    const created = SecuritySettingsResponseSchema.parse(
      (
        await jsonRequest(app, "POST", API_PATHS.SETTINGS_PII_ITEMS, {
          name: "工号码",
          match_type: "regex",
          pattern: "GH-\\d{6}",
          placeholder: "[REDACTED_CODE]",
        })
      ).json,
    );
    const item = created.pii.custom_items.find((i) => i.pattern === "GH-\\d{6}");
    expect(item).toBeDefined();
    expect(item?.enabled).toBe(true);
    expect(item?.id.startsWith("pii-item-")).toBe(true);

    const patched = SecuritySettingsResponseSchema.parse(
      (
        await jsonRequest(app, "PATCH", API_PATHS.SETTINGS_PII_ITEMS, {
          id: item!.id,
          enabled: false,
        })
      ).json,
    );
    expect(patched.pii.custom_items.find((i) => i.id === item!.id)?.enabled).toBe(false);

    const removed = SecuritySettingsResponseSchema.parse(
      (await jsonRequest(app, "DELETE", API_PATHS.SETTINGS_PII_ITEMS, { id: item!.id })).json,
    );
    expect(removed.pii.custom_items.some((i) => i.id === item!.id)).toBe(false);

    const invalidRegex = await jsonRequest(app, "POST", API_PATHS.SETTINGS_PII_ITEMS, {
      name: "坏正则",
      match_type: "regex",
      pattern: "([bad",
      placeholder: "[X]",
    });
    expect(invalidRegex.status).toBe(422);
    expect(ApiErrorEnvelopeSchema.parse(invalidRegex.json).error.code).toBe("PII_PATTERN_INVALID");

    const ghost = await jsonRequest(app, "DELETE", API_PATHS.SETTINGS_PII_ITEMS, {
      id: "pii-item-ghost",
    });
    expect(ghost.status).toBe(404);
    closeStore(services.store);
  });

  it("审计保留天数：更新立即生效并清理过期日志；越界 422；流水回显新保留天数", async () => {
    const vault = createTempVault("cheeses-api-retention-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();

    const updated = SecuritySettingsResponseSchema.parse(
      (
        await jsonRequest(app, "PATCH", API_PATHS.SETTINGS_AUDIT_RETENTION, {
          audit_retention_days: 60,
        })
      ).json,
    );
    expect(updated.audit_retention_days).toBe(60);

    for (const invalid of [0, 3651]) {
      const res = await jsonRequest(app, "PATCH", API_PATHS.SETTINGS_AUDIT_RETENTION, {
        audit_retention_days: invalid,
      });
      expect(res.status).toBe(422);
    }

    const logs = AuditLogsResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.AUDIT_LOGS}?limit=10`)).json,
    );
    expect(logs.retention_days).toBe(60);
    closeStore(services.store);
  });

  it("统一流水：sync 与 ai 归并、四类 category 精确过滤互不串类、limit/total 同步、不含正文", async () => {
    const vault = createTempVault("cheeses-api-audit-");
    writeVaultFile(vault.realDir, "notes/a.md", "# A\n\n正文。\n");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();

    // 制造三类事件：手动校准（sync）+ 连通测试（llm_call）+ 派生层直写 pii_event / mcp_query
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    setEnv("CHEESES_AI_DISCOVERY_BASE_URL", "http://127.0.0.1:9/v1");
    setEnv("CHEESES_AI_DISCOVERY_MODEL", "m");
    await jsonRequest(app, "POST", API_PATHS.AI_MODELS_TEST, { task: "discovery" });
    services.store.appendAiAuditLog({
      category: "pii_event",
      operation: "discovery",
      actor: "LocalOwner",
      provider: "",
      request_model: "",
      response_model: "",
      input_tokens: null,
      output_tokens: null,
      finish_reason: "",
      status: "skipped",
      ref_ids: [],
      detail_summary: "自动跳过 1 篇（镜像单测种子）",
      duration_ms: 3,
    });
    services.store.appendAiAuditLog({
      category: "mcp_query",
      operation: "search_concepts",
      actor: "AIConsumer",
      provider: "mcp_http",
      request_model: "",
      response_model: "",
      input_tokens: null,
      output_tokens: null,
      finish_reason: "",
      status: "ok",
      ref_ids: [],
      detail_summary: "MCP 查询（镜像单测种子）",
      duration_ms: 4,
    });

    const all = AuditLogsResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.AUDIT_LOGS}?limit=100&category=all`)).json,
    );
    const sources = new Set(all.items.map((i) => i.source));
    expect(sources.has("sync")).toBe(true);
    expect(sources.has("ai")).toBe(true);
    expect(all.items.some((i) => i.category === "llm_call")).toBe(true);
    expect(all.items.some((i) => i.category === "pii_event")).toBe(true);
    expect(all.items.some((i) => i.category === "mcp_query")).toBe(true);
    // created_at DESC 归并排序
    for (let i = 1; i < all.items.length; i++) {
      expect(all.items[i - 1]!.created_at >= all.items[i]!.created_at).toBe(true);
    }

    const syncOnly = AuditLogsResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.AUDIT_LOGS}?category=sync`)).json,
    );
    expect(syncOnly.items.length).toBeGreaterThan(0);
    expect(syncOnly.items.every((i) => i.source === "sync" && i.category === "sync")).toBe(true);
    expect(syncOnly.total).toBe(syncOnly.items.length); // 过滤后口径的 total

    // AI 子类精确过滤：llm_call 严禁混入 pii_event / mcp_query / sync
    const llmOnly = AuditLogsResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.AUDIT_LOGS}?category=llm_call`)).json,
    );
    expect(llmOnly.items.length).toBeGreaterThan(0);
    expect(llmOnly.items.every((i) => i.category === "llm_call" && i.source === "ai")).toBe(true);
    expect(llmOnly.total).toBe(all.items.filter((i) => i.category === "llm_call").length);

    const piiOnly = AuditLogsResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.AUDIT_LOGS}?category=pii_event`)).json,
    );
    expect(piiOnly.items).toHaveLength(1);
    expect(piiOnly.items[0]?.operation).toBe("discovery");
    expect(piiOnly.items[0]?.status).toBe("skipped");
    expect(piiOnly.total).toBe(1);

    const mcpOnly = AuditLogsResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.AUDIT_LOGS}?category=mcp_query`)).json,
    );
    expect(mcpOnly.items).toHaveLength(1);
    expect(mcpOnly.items[0]?.actor).toBe("AIConsumer");

    // limit 截断与 total 口径同步：limit 只截 items，total 仍为过滤后全量
    const llmLimited = AuditLogsResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.AUDIT_LOGS}?limit=1&category=llm_call`)).json,
    );
    expect(llmLimited.items).toHaveLength(1);
    expect(llmLimited.total).toBe(llmOnly.total);

    const limited = AuditLogsResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.AUDIT_LOGS}?limit=1`)).json,
    );
    expect(limited.items.length).toBe(1);

    // 非法参数 422（shared 严格 Schema：limit 越界 / 未知 category）
    const badLimit = await jsonRequest(app, "GET", `${API_PATHS.AUDIT_LOGS}?limit=500`);
    expect(badLimit.status).toBe(422);
    const badCategory = await jsonRequest(app, "GET", `${API_PATHS.AUDIT_LOGS}?category=ghost`);
    expect(badCategory.status).toBe(422);
    closeStore(services.store);
  });

  it("启动时按 local-security.json#audit_retention_days 自动清理过期审计流水（契约 06 §5.3）", async () => {
    const vault = createTempVault("cheeses-boot-prune-");
    const first = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await first.services.system.initializeOnBoot();
    first.services.localSecurity.setAuditRetentionDays(7);
    first.services.store.appendAiAuditLog({
      category: "llm_call",
      operation: "discovery",
      actor: "LocalOwner",
      provider: "api.example.com",
      request_model: "gpt-test",
      response_model: "gpt-test",
      input_tokens: 1,
      output_tokens: 1,
      finish_reason: "stop",
      status: "ok",
      ref_ids: [],
      detail_summary: "近期流水",
      duration_ms: 10,
    });
    closeStore(first.services.store);

    // 直接插入一条 30 天前过期审计行，模拟上次运行遗留
    const Database = (await import("better-sqlite3")).default;
    const db = new Database(path.join(vault.realDir, ".cheeses", "index.sqlite"));
    db.prepare(
      "INSERT INTO ai_audit_logs (category, operation, actor, provider, request_model, response_model, finish_reason, status, ref_ids_json, detail_summary, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      "llm_call",
      "discovery",
      "LocalOwner",
      "api.example.com",
      "gpt-test",
      "gpt-test",
      "stop",
      "ok",
      "[]",
      "过期流水",
      5,
      "2020-01-01T00:00:00.000Z",
    );
    db.close();

    // 重启 boot：initializeOnBoot 应自动清理超 7 天记录，仅保留近期流水
    const second = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await second.services.system.initializeOnBoot();
    const remaining = second.services.store.listRecentAuditLogs(50);
    expect(remaining.some((row) => row.detail_summary === "过期流水")).toBe(false);
    expect(remaining.some((row) => row.detail_summary === "近期流水")).toBe(true);
    closeStore(second.services.store);
  });

  it("ADR-058 页面模型配置：PATCH /api/settings/ai-models 0600 落盘、0 明文回显、按任务覆盖与恢复默认", async () => {
    const vault = createTempVault("cheeses-api-ai-models-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();

    const secretDefault = "sk-default-ui-secret-99887766";
    const secretWiki = "sk-wiki-override-secret-11223344";

    // 1. 保存统一默认模型 → 全部 3 任务自动生效，且响应与 GET /api/ai/status 均 0 明文密钥
    const saved = await jsonRequest(app, "PATCH", API_PATHS.SETTINGS_AI_MODELS, {
      default_model: {
        base_url: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
        api_key: secretDefault,
      },
    });
    expect(saved.status).toBe(200);
    const savedRaw = JSON.stringify(saved.json);
    expect(savedRaw).not.toContain(secretDefault);
    const savedBody = saved.json as {
      models: Array<{
        task: string;
        enabled: boolean;
        source?: string;
        api_key_configured: boolean;
      }>;
      ai_models_config: { default_model: { api_key_masked: string } };
    };
    expect(
      savedBody.models
        .filter((m) => m.task !== "embedding")
        .every((m) => m.enabled && m.source === "ui_default"),
    ).toBe(true);
    const embeddingSlot = savedBody.models.find((m) => m.task === "embedding");
    expect(embeddingSlot?.enabled).toBe(false);
    expect(embeddingSlot?.source).toBe("none");
    expect(savedBody.ai_models_config.default_model.api_key_masked).toContain("••••");

    // 验证落盘 0600 私有文件（Windows 依赖用户目录 ACL，ADR-108）
    const secPath = path.join(vault.realDir, ".cheeses", "local-security.json");
    if (process.platform !== "win32") {
      expect(fs.statSync(secPath).mode & 0o777).toBe(0o600);
    } else {
      expect(fs.existsSync(secPath)).toBe(true);
    }

    // 2. 单独覆盖 wiki 任务模型
    const overridden = await jsonRequest(app, "PATCH", API_PATHS.SETTINGS_AI_MODELS, {
      overrides: {
        wiki: {
          base_url: "https://api.deepseek.com/v1",
          model: "deepseek-chat",
          api_key: secretWiki,
        },
      },
    });
    expect(overridden.status).toBe(200);
    expect(JSON.stringify(overridden.json)).not.toContain(secretWiki);
    const overriddenModels = (
      overridden.json as { models: Array<{ task: string; model: string; source?: string }> }
    ).models;
    expect(overriddenModels.find((m) => m.task === "wiki")?.source).toBe("ui_override");
    expect(overriddenModels.find((m) => m.task === "wiki")?.model).toBe("deepseek-chat");
    expect(overriddenModels.find((m) => m.task === "discovery")?.source).toBe("ui_default");

    // 3. 清除 wiki 覆盖 → 回退到统一默认模型
    const cleared = await jsonRequest(app, "PATCH", API_PATHS.SETTINGS_AI_MODELS, {
      overrides: { wiki: null },
    });
    expect(cleared.status).toBe(200);
    const clearedModels = (
      cleared.json as { models: Array<{ task: string; model: string; source?: string }> }
    ).models;
    expect(clearedModels.find((m) => m.task === "wiki")?.source).toBe("ui_default");
    expect(clearedModels.find((m) => m.task === "wiki")?.model).toBe("gpt-4o-mini");

    // 4. 非法 URL 返回 422
    const badUrl = await jsonRequest(app, "PATCH", API_PATHS.SETTINGS_AI_MODELS, {
      default_model: { base_url: "ftp://invalid.example.com" },
    });
    expect(badUrl.status).toBe(422);
    closeStore(services.store);
  });
});
