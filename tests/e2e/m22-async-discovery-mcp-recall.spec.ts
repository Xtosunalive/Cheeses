import fs from "node:fs";
import path from "node:path";
import { API_PATHS } from "../../packages/shared/src/index.js";
import { expect, navigateToView, test } from "./browser-helpers.js";
import { type IsolatedFullStackHandle, startIsolatedFullStack } from "./fixtures.js";
import { type MockLlmEndpoint, buildChatCompletion, startMockLlmEndpoint } from "./m8-fixtures.js";

/**
 * M22 端到端全栈隔离回归（`剧本 22` / 方案 1B）：
 * 1. 「设置 → 语义编译」回归纯配置页（零「编译状态」卡片与状态机）；
 * 2. 「数据源」收件箱点击统一批量「AI 发现」：单篇成功、单篇持续 504 失败 →
 *    目录树红点 + 收件箱待处理队列置顶失败行 + 文档详情页头单行告警；
 * 3. 在文档详情页点击「重试发现」成功后，告警条与目录树红点立即清退；
 * 4. 重跑未改动文档命中 `discovery_chunk_cache`（0 额外 LLM 调用）；
 * 5. MCP `search_concepts` 接受自然语言中文整句并命中目标已确认概念，未授权域 0 泄漏。
 */

test.describe("v3.0 M22 剧本 22：异步批量发现、文件级失败重试与 MCP 三路召回", () => {
  let mockLlm: MockLlmEndpoint | undefined;
  let stack: IsolatedFullStackHandle | undefined;
  let brokenShouldFail = true;
  let okDocCalls = 0;

  test.beforeAll(async () => {
    mockLlm = await startMockLlmEndpoint();
    mockLlm.setResponseScript((req) => {
      if (req.rawBody.includes("【跨篇同义归并候选清单】")) {
        return {
          status: 200,
          body: buildChatCompletion(JSON.stringify({ clusters: [] }), "mock-local-qwen"),
        };
      }
      if (req.rawBody.includes("块级派生缓存")) {
        if (brokenShouldFail) {
          return { status: 504, body: { error: { message: "upstream timeout" } } };
        }
        return {
          status: 200,
          body: buildChatCompletion(
            JSON.stringify({
              concepts: [
                {
                  name: "块级派生缓存",
                  key_points: ["未改动分块直接跳过大模型"],
                  properties: {},
                  evidence: [{ locator: "L3", excerpt: "块级派生缓存跳过未改动正文。" }],
                  summary: "按指纹复用文档分块提炼结果。",
                },
              ],
              clusters: [],
              relations: [],
            }),
            "mock-local-qwen",
          ),
        };
      }
      okDocCalls += 1;
      return {
        status: 200,
        body: buildChatCompletion(
          JSON.stringify({
            concepts: [
              {
                name: "命令队列",
                key_points: ["单进程串行写通道"],
                properties: {},
                evidence: [{ locator: "L3", excerpt: "命令队列保障原子串行写盘。" }],
                summary: "串行化全部真身写盘动作防止覆盖。",
              },
            ],
            clusters: [],
            relations: [],
          }),
          "mock-local-qwen",
        ),
      };
    });

    stack = await startIsolatedFullStack({
      prepareVault: (vaultDir) => {
        fs.mkdirSync(path.join(vaultDir, "notes"), { recursive: true });
        fs.writeFileSync(
          path.join(vaultDir, "notes/ok.md"),
          "# 写通道设计\n\n命令队列保障原子串行写盘。\n",
          "utf8",
        );
        fs.writeFileSync(
          path.join(vaultDir, "notes/broken.md"),
          "# 缓存策略\n\n块级派生缓存跳过未改动正文。\n",
          "utf8",
        );
      },
    });
    // 配置本机回环发现模型（走页面设置接口，免云端白名单）
    const patchRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.SETTINGS_AI_MODELS}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        default_model: {
          base_url: mockLlm.baseUrl,
          model: "mock-local-qwen",
          api_key: "local-mock-key",
        },
      }),
    });
    expect(patchRes.status).toBe(200);
  });

  test.afterAll(async () => {
    if (stack) await stack.stop();
    if (mockLlm) await mockLlm.stop();
  });

  test("Settings stays pure-config, Sources runs batch discovery + retries failed doc + reuses chunk cache, and MCP 3-way recalls natural language", async ({
    page,
  }) => {
    if (!stack) throw new Error("Stack not ready");

    // 1. 设置 → 语义编译：纯配置页，无「编译状态」卡片
    await page.goto(`${stack.webBaseUrl}/#/settings/ai-discovery`, { waitUntil: "networkidle" });
    await expect(page.getByTestId("settings-ai-discovery-panel")).toBeVisible();
    await expect(page.getByTestId("ai-preferences-card")).toBeVisible();
    await expect(page.getByTestId("ai-status-card")).toHaveCount(0);

    // 2. 数据源收件箱：点击统一批量「AI 发现」
    await navigateToView(page, "数据源");
    const batchBtn = page.getByTestId("btn-batch-ai-discovery");
    await expect(batchBtn).toBeVisible();
    await batchBtn.click();

    // 等待异步作业收敛：broken.md 失败后在目录树呈红点、收件箱待处理队列置顶
    await expect(page.getByTestId("doc-tree-discovery-failed-dot")).toHaveCount(1, {
      timeout: 15_000,
    });
    const failedRow = page.locator('[data-testid="inbox-row"][data-inbox-kind="discovery_failed"]');
    await expect(failedRow).toHaveCount(1);
    await expect(failedRow).toContainText("AI 发现失败");

    // 3. 点开失败文档详情：页头呈单行失败告警 → 恢复端点后点「重试发现」立即清退红点与告警
    await failedRow.click();
    await expect(page.getByTestId("document-discovery-failed-banner")).toBeVisible();
    brokenShouldFail = false;
    await page.getByTestId("btn-retry-document-discovery").click();
    await expect(page.getByTestId("document-discovery-failed-banner")).toHaveCount(0, {
      timeout: 15_000,
    });
    await expect(page.getByTestId("doc-tree-discovery-failed-dot")).toHaveCount(0);

    // 4. 核验块级缓存复用：对已成功的 notes/ok.md 再次触发单篇发现，LLM 调用数不增加（0 额外出网）
    const callsBeforeCacheCheck = okDocCalls;
    const treeRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.DOCUMENTS_TREE}`);
    const treeJson = (await treeRes.json()) as {
      items: Array<{ id: string; relative_path: string }>;
    };
    const okDoc = treeJson.items.find((i) => i.relative_path === "notes/ok.md")!;
    const cachedJobStart = await fetch(`${stack.apiBaseUrl}${API_PATHS.AI_DISCOVERY_JOBS}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scope: "document", document_id: okDoc.id }),
    });
    expect(cachedJobStart.status).toBe(202);
    const { job: startedCachedJob } = (await cachedJobStart.json()) as {
      job: { job_id: string };
    };
    let finalCachedJob: { status: string; cached_chunks: number } | undefined;
    for (let i = 0; i < 30; i++) {
      const poll = await fetch(
        `${stack.apiBaseUrl}/api/ai/discovery/jobs/${encodeURIComponent(startedCachedJob.job_id)}`,
      );
      const polled = (await poll.json()) as { job: { status: string; cached_chunks: number } };
      if (polled.job.status !== "running") {
        finalCachedJob = polled.job;
        break;
      }
      await page.waitForTimeout(100);
    }
    expect(finalCachedJob?.status).toBe("completed");
    expect(finalCachedJob?.cached_chunks).toBeGreaterThanOrEqual(1);
    expect(okDocCalls).toBe(callsBeforeCacheCheck);

    // 5. MCP 三路确定性召回：新建开放域 + 开放概念 + 未开放私有概念，自然语言整句提问只命开放概念
    const openConceptRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.CONCEPTS}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "命令队列",
        aliases: ["CommandService"],
        summary: "串行化全部真身写盘动作防止覆盖。",
        key_points: ["单进程串行执行"],
        tags: ["原子写"],
        properties: {},
      }),
    });
    expect(openConceptRes.status).toBe(200);
    const openConceptId = ((await openConceptRes.json()) as { concept: { id: string } }).concept.id;

    const secretConceptRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.CONCEPTS}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "命令队列私有草稿",
        aliases: [],
        summary: "未开放私有内容。",
        key_points: [],
        tags: [],
        properties: {},
      }),
    });
    expect(secretConceptRes.status).toBe(200);

    const domRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.DOMAINS}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "后端工程", linked_concept_ids: [openConceptId] }),
    });
    expect(domRes.status).toBe(200);
    const domainId = ((await domRes.json()) as { domain: { id: string } }).domain.id;

    await fetch(`${stack.apiBaseUrl}${API_PATHS.SETTINGS_ACCESS_POLICY}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mcp_exposure: { allowed_domain_ids: [domainId] } }),
    });

    const tokenRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.MCP_TOKENS}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "m22-e2e", scoped_domain_ids: [domainId] }),
    });
    expect(tokenRes.status).toBe(200);
    const bearer = ((await tokenRes.json()) as { token: string }).token;

    const mcpSearchRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.MCP_HTTP_ENDPOINT}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${bearer}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "search_concepts",
          arguments: { query: "请问命令队列是怎么防止覆盖的？", limit: 10, offset: 0 },
        },
      }),
    });
    expect(mcpSearchRes.status).toBe(200);
    const rawMcpText = await mcpSearchRes.text();
    expect(rawMcpText).toContain("命令队列");
    expect(rawMcpText).not.toContain("命令队列私有草稿");
  });
});
