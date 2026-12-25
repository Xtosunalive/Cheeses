import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import {
  API_PATHS,
  ContextLayerSummarySchema,
  SummaryQueueStatusSchema,
  apiPathHelpers,
} from "../../packages/shared/src/index.js";
import { expect, test } from "./browser-helpers.js";
import {
  type IsolatedFullStackHandle,
  type IsolatedVault,
  addIgnorePathViaApi,
  createIsolatedVault,
  removeIgnorePathViaApi,
  scanLibraryViaApi,
  startIsolatedFullStack,
  startIsolatedServer,
  writeTextFile,
} from "./fixtures.js";

const requireFromServer = createRequire(
  path.join(import.meta.dirname, "../../apps/server/src/app.js"),
);

const tar = requireFromServer("tar") as {
  list(options: {
    file: string;
    strict?: boolean;
    onReadEntry?: (entry: { path: string; type: string }) => void;
  }): Promise<void>;
};

interface SqliteStatement {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): { changes: number };
}

interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  pragma(sql: string): unknown;
  close(): void;
}

const BetterSqlite3 = requireFromServer("better-sqlite3") as new (
  filename: string,
  options?: { readonly?: boolean },
) => SqliteDatabase;

interface V38MockAiServer {
  readonly baseUrl: string;
  setEmbeddingFail(fail: boolean): void;
  embeddingCallCount(): number;
  chatCallCount(): number;
  stop(): Promise<void>;
}

async function startV38MockAiServer(): Promise<V38MockAiServer> {
  let failEmbedding = false;
  let embedCalls = 0;
  let chatCalls = 0;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const urlPath = (req.url ?? "").split("?")[0] ?? "";
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let parsed: Record<string, unknown> = {};
      try {
        parsed = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
      } catch {
        parsed = {};
      }

      if (urlPath.endsWith("/embeddings")) {
        embedCalls += 1;
        if (failEmbedding) {
          res.writeHead(503, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { message: "mock embedding unavailable" } }));
          return;
        }
        const rawInput = parsed.input;
        const inputs = Array.isArray(rawInput)
          ? rawInput.map(String)
          : typeof rawInput === "string"
            ? [rawInput]
            : [""];
        const data = inputs.map((text, index) => {
          const isSemanticTarget = text.includes("紧急止损") || text.includes("摘除异常节点");
          const embedding = isSemanticTarget ? [1, 0, 0, 0] : [0, 1, 0, 0];
          return { object: "embedding", index, embedding };
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            model: typeof parsed.model === "string" ? parsed.model : "mock-embed",
            data,
            usage: { prompt_tokens: inputs.length * 4, total_tokens: inputs.length * 4 },
          }),
        );
        return;
      }

      if (urlPath.endsWith("/chat/completions")) {
        chatCalls += 1;
        const messages = Array.isArray(parsed.messages)
          ? (parsed.messages as Array<{ role?: string; content?: string }>)
          : [];
        const userMsg = messages.find((m) => m.role === "user")?.content ?? "";
        const content = userMsg.includes("行号区间")
          ? JSON.stringify({
              l0: "夜间宕机需先摘除异常节点并全量回滚",
              l1_facts: ["摘除异常节点隔离故障", "执行全量回滚恢复服务"],
            })
          : "ok";
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: `mock-chat-${chatCalls}`,
            model: typeof parsed.model === "string" ? parsed.model : "mock-chat",
            choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 12, total_tokens: 22 },
          }),
        );
        return;
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    setEmbeddingFail: (fail: boolean) => {
      failEmbedding = fail;
    },
    embeddingCallCount: () => embedCalls,
    chatCallCount: () => chatCalls,
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function waitForSummaryQueueSettled(apiBaseUrl: string) {
  for (let i = 0; i < 60; i++) {
    const res = await fetch(`${apiBaseUrl}${API_PATHS.SUMMARY_QUEUE_STATUS}`);
    expect(res.status).toBe(200);
    const status = SummaryQueueStatusSchema.parse(await res.json());
    if (status.state !== "running" && status.processed_count >= 1) {
      return status;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Timed out waiting for summary queue to settle");
}

async function waitForSemanticRecallReady(apiBaseUrl: string, query: string): Promise<string> {
  for (let i = 0; i < 60; i++) {
    const res = await fetch(
      `${apiBaseUrl}${API_PATHS.PASSAGES_SEARCH}?q=${encodeURIComponent(query)}&limit=10`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      recall_route?: string;
      items: Array<{ passage_id: string; recall_source?: string }>;
    };
    const hit = body.items.find((item) => item.recall_source === "semantic");
    if (body.recall_route === "hybrid_semantic" && hit) {
      return hit.passage_id;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for semantic recall on query "${query}"`);
}

async function findPassageId(apiBaseUrl: string, query: string): Promise<string> {
  const res = await fetch(
    `${apiBaseUrl}${API_PATHS.PASSAGES_SEARCH}?q=${encodeURIComponent(query)}&limit=10`,
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as { items: Array<{ passage_id: string }> };
  const first = body.items[0];
  if (!first) throw new Error(`No passage found for query: ${query}`);
  return first.passage_id;
}

test.describe("v3.8 W5 全链与负例 E2E 回归", () => {
  test("设置页三槽位与语义/摘要开关 + 搜索路由标识/默认折叠摘要/跳原文 + 向量降级", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const mockAi = await startV38MockAiServer();
    const stack = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      seedExcludedNoise: false,
      extraEnv: { CHEESES_EMBEDDING_QUERY_COOLDOWN_MS: "200" },
      prepareVault: (dir) => {
        writeTextFile(
          dir,
          "ops/runbook.md",
          ["# 夜间值班手册", "", "夜间服务宕机后，先摘除异常节点再执行全量回滚。"].join("\n"),
        );
      },
    });

    try {
      // 1. #/settings/models 验证三槽位可见并配置本地 mock 模型
      await page.goto(`${stack.webBaseUrl}/#/settings/models`, { waitUntil: "networkidle" });
      await expect(page.getByTestId("ai-models-card")).toBeVisible();
      await expect(page.getByTestId("ai-model-row-discovery")).toContainText("证据自动整理");
      await expect(page.getByTestId("ai-model-row-embedding")).toContainText("语义检索模型");
      await expect(page.getByTestId("ai-model-row-summary")).toContainText("L0/L1 分层摘要");

      await page.getByTestId("default-model-base-url").fill(mockAi.baseUrl);
      await page.getByTestId("default-model-name").fill("mock-chat");
      await page.getByTestId("default-model-api-key").fill("mock-key");
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(API_PATHS.SETTINGS_AI_MODELS) && res.request().method() === "PATCH",
        ),
        page.getByTestId("btn-save-default-model").click(),
      ]);

      await page.getByTestId("btn-override-model-embedding").click();
      await page.getByTestId("override-base-url-embedding").fill(mockAi.baseUrl);
      await page.getByTestId("override-model-embedding").fill("mock-embed");
      await page.getByTestId("override-api-key-embedding").fill("mock-key");
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(API_PATHS.SETTINGS_AI_MODELS) && res.request().method() === "PATCH",
        ),
        page.getByTestId("btn-save-override-embedding").click(),
      ]);

      // 2. #/settings/ai-discovery 显式开启 Embedding 索引与 L0/L1 分层摘要
      await page.getByTestId("settings-menu-ai-discovery").click();
      await expect(page.getByTestId("semantic-summary-card")).toBeVisible();

      const embSwitch = page.getByTestId("embedding-index-switch");
      await expect(embSwitch).toHaveAttribute("aria-checked", "false");
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(API_PATHS.SETTINGS_AI_MODELS) && res.request().method() === "PATCH",
        ),
        embSwitch.click(),
      ]);
      await expect(embSwitch).toHaveAttribute("aria-checked", "true");

      // 无需调用 /api/library/scan，开启向量索引开关后应自动增量产出向量（已建向量 > 0）
      await expect(page.getByTestId("embedding-index-status")).toContainText(/已建向量 [1-9]\d*/, {
        timeout: 15_000,
      });
      const semanticPassageId = await waitForSemanticRecallReady(
        stack.apiBaseUrl,
        "故障发生后怎样紧急止损",
      );

      // 点击「立即更新」按钮正常触发增量同步请求并弹出中文 Toast
      const [syncReq] = await Promise.all([
        page.waitForRequest(
          (req) => req.url().includes(API_PATHS.SETTINGS_AI_MODELS) && req.method() === "PATCH",
        ),
        page.getByTestId("btn-embedding-sync-now").click(),
      ]);
      expect(syncReq.postDataJSON()).toEqual({ embedding_index_enabled: true });
      await expect(
        page.getByTestId("app-toast").filter({ hasText: "已触发语义索引增量更新" }),
      ).toBeVisible();
      await expect(page.getByTestId("embedding-index-status")).toContainText(/已建向量 [1-9]\d*/);

      const sumSwitch = page.getByTestId("summary-consent-switch");
      await expect(sumSwitch).toHaveAttribute("aria-checked", "false");
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(API_PATHS.SETTINGS_SUMMARY_CONSENT_ENABLE) &&
            res.request().method() === "POST",
        ),
        sumSwitch.click(),
      ]);
      await expect(sumSwitch).toHaveAttribute("aria-checked", "true");

      // 点击摘要「立即更新」触发摘要生成（全流程无需调用 /api/library/scan）
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(API_PATHS.SUMMARY_QUEUE_RUN) && res.request().method() === "POST",
        ),
        page.getByTestId("btn-run-summary-queue").click(),
      ]);
      await waitForSummaryQueueSettled(stack.apiBaseUrl);

      // 3. #/search 验证精确匹配 vs 语义补全、无裸分值、AI 摘要默认折叠与出处行号跳 L2
      await page.goto(`${stack.webBaseUrl}/#/search`, { waitUntil: "networkidle" });
      const searchInput = page.getByTestId("search-workbench-input");
      await searchInput.fill("夜间服务宕机");

      const exactBadge = page.getByTestId(`passage-recall-source-${semanticPassageId}`);
      await expect(exactBadge).toHaveText("精准匹配");
      await expect(page.getByTestId(`search-passage-card-${semanticPassageId}`)).not.toContainText(
        /score|0\.\d{2}/,
      );

      // 自然回忆语义补全（与原段无 2 字重合，仅走向量命中）
      await searchInput.fill("故障发生后怎样紧急止损");
      await expect(exactBadge).toHaveText("语义补全");
      await expect(page.getByTestId(`search-passage-card-${semanticPassageId}`)).not.toContainText(
        /score|0\.\d{2}/,
      );

      // 原段卡与右栏 AI 摘要默认折叠
      const cardEl = page.getByTestId(`search-passage-card-${semanticPassageId}`);
      await expect(
        cardEl.getByTestId(`passage-summary-trigger-${semanticPassageId}`),
      ).toBeVisible();
      await expect(cardEl.getByTestId(`passage-summary-ready-${semanticPassageId}`)).toHaveCount(0);

      await page.getByTestId(`passage-select-${semanticPassageId}`).click();
      const previewSummary = page.getByTestId("passage-preview-summary");
      await expect(previewSummary).toBeVisible();
      await expect(
        previewSummary.getByTestId(`passage-summary-trigger-${semanticPassageId}`),
      ).toBeVisible();
      await expect(
        previewSummary.getByTestId(`passage-summary-ready-${semanticPassageId}`),
      ).toHaveCount(0);

      // 展开原段卡内 AI 摘要并核验内容
      await cardEl.getByTestId(`passage-summary-trigger-${semanticPassageId}`).click();
      const cardReady = cardEl.getByTestId(`passage-summary-ready-${semanticPassageId}`);
      await expect(cardReady).toBeVisible();
      await expect(cardReady).toContainText("夜间宕机需先摘除异常节点并全量回滚");
      await expect(cardReady).toContainText("摘除异常节点隔离故障");

      // 展开右栏 AI 摘要并点击出处行号跳转原文 L2
      await previewSummary.getByTestId(`passage-summary-trigger-${semanticPassageId}`).click();
      await expect(
        previewSummary.getByTestId(`passage-summary-ready-${semanticPassageId}`),
      ).toBeVisible();
      await previewSummary.getByTestId(`passage-summary-cite-${semanticPassageId}-0`).click();
      await expect(page.getByTestId("documents-view")).toBeVisible();
      await expect(page.locator('[data-line-no="3"]')).toBeVisible();

      // 4. 模拟 Embedding 端点故障时搜索原段列表顶部展示向量降级提示
      mockAi.setEmbeddingFail(true);
      await new Promise((r) => setTimeout(r, 250));
      await page.goto(`${stack.webBaseUrl}/#/search?q=${encodeURIComponent("夜间服务宕机")}`, {
        waitUntil: "networkidle",
      });
      await expect(page.getByTestId("search-vector-degraded-alert")).toBeVisible();
      await expect(page.getByTestId("search-vector-degraded-alert")).toContainText(
        "语义搜索暂时不可用，已切换为关键词匹配",
      );
      await expect(page.getByTestId(`search-passage-card-${semanticPassageId}`)).toBeVisible();
    } finally {
      await stack.stop();
      await mockAi.stop();
    }
  });

  test("设置页 MCP 目录授权、助手视角试查 L0/L1/L2、撤权/排除负例与切库 A→B→A 隔离", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const mockAi = await startV38MockAiServer();
    const regDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-v38-pw-reg-"));
    const registryPath = path.join(regDir, "libraries.json");
    const vaultB: IsolatedVault = createIsolatedVault({
      seedNotes: false,
      seedInitialConcept: false,
      seedExcludedNoise: false,
    });
    writeTextFile(
      vaultB.dir,
      "notes/beta.md",
      "# 库 B 专属笔记\n\nTokenBetaOnly：仅属于库 B 的排障内容。\n",
    );

    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      seedExcludedNoise: false,
      extraEnv: { CHEESES_LIBRARY_REGISTRY_PATH: registryPath },
      prepareVault: (dir) => {
        writeTextFile(
          dir,
          "allowed/guide.md",
          "# 排障指南\n\nTokenAlphaGuide：重启前先保存现场线程转储。\n",
        );
        writeTextFile(
          dir,
          "secret/payroll.md",
          "# 内部薪资\n\nTokenSecretHidden：本季度绩效奖金明细。\n",
        );
      },
    });

    try {
      await addIgnorePathViaApi(stack.apiBaseUrl, stack.vault, { path_prefix: "secret/" });
      const patchRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.SETTINGS_AI_MODELS}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          default_model: { base_url: mockAi.baseUrl, model: "mock-chat", api_key: "k" },
        }),
      });
      expect(patchRes.status).toBe(200);
      const consentRes = await fetch(
        `${stack.apiBaseUrl}${API_PATHS.SETTINGS_SUMMARY_CONSENT_ENABLE}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ local_dir_prefixes: [] }),
        },
      );
      expect(consentRes.status).toBe(200);
      await scanLibraryViaApi(stack.apiBaseUrl);
      await waitForSummaryQueueSettled(stack.apiBaseUrl);
      const guidePassageId = await findPassageId(stack.apiBaseUrl, "TokenAlphaGuide");

      // 1. 进入 #/settings/mcp 验证默认关闭与排除目录灰置不可勾选
      await page.goto(`${stack.webBaseUrl}/#/settings/mcp`, { waitUntil: "networkidle" });
      const exposureCard = page.getByTestId("mcp-passage-exposure-card");
      await expect(exposureCard).toBeVisible();
      const exposureSwitch = page.getByTestId("mcp-passage-exposure-switch");
      await expect(exposureSwitch).toHaveAttribute("aria-checked", "false");

      const excludedDir = page.getByTestId("mcp-exposure-dir-secret");
      await expect(excludedDir).toHaveAttribute("data-excluded", "true");
      await expect(excludedDir).toContainText("已排除，对外隐藏原段、存档摘录与摘要");
      const excludedCheckbox = excludedDir.locator(
        "xpath=ancestor::div[contains(@class,'ant-tree-treenode')]//span[@role='checkbox']",
      );
      await expect(excludedCheckbox).toHaveClass(/ant-tree-checkbox-disabled/);

      // 2. 勾选 allowed 目录并保存后，试查 L1 / L0 / L2 返回授权目录结果且排除目录不可见
      await exposureSwitch.click();
      const allowedCheckbox = page
        .getByTestId("mcp-exposure-dir-allowed")
        .locator(
          "xpath=ancestor::div[contains(@class,'ant-tree-treenode')]//span[@role='checkbox']",
        );
      await allowedCheckbox.click();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(API_PATHS.SETTINGS_ACCESS_POLICY) &&
            res.request().method() === "PATCH",
        ),
        page.getByTestId("btn-save-mcp-passage-exposure").click(),
      ]);

      const previewInput = page.getByTestId("mcp-preview-query-input");
      await previewInput.fill("TokenAlphaGuide");
      await page.getByTestId("btn-mcp-preview-search").click();

      const previewItem = page.getByTestId(`mcp-preview-item-${guidePassageId}`);
      await expect(previewItem).toBeVisible();
      await expect(previewItem).toContainText("标准");
      await expect(previewItem).toContainText("摘除异常节点隔离故障");

      // 切换 L0（精简）
      await page.getByTestId("mcp-preview-detail-level").getByText("精简（仅摘要）").click();
      await expect(previewItem).toContainText("精简");
      await expect(previewItem).toContainText("夜间宕机需先摘除异常节点并全量回滚");

      // 切换 L2（完整）
      await page.getByTestId("mcp-preview-detail-level").getByText("完整（原文片段）").click();
      await expect(previewItem).toContainText("完整");
      await expect(previewItem).toContainText("TokenAlphaGuide：重启前先保存现场线程转储。");

      // 排除目录查询无结果
      await previewInput.fill("TokenSecretHidden");
      await page.getByTestId("btn-mcp-preview-search").click();
      await expect(page.getByTestId("mcp-preview-empty")).toBeVisible();

      // 3. 撤权负例：关闭 MCP 暴露开关保存后立即无结果
      await exposureSwitch.click();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(API_PATHS.SETTINGS_ACCESS_POLICY) &&
            res.request().method() === "PATCH",
        ),
        page.getByTestId("btn-save-mcp-passage-exposure").click(),
      ]);
      await previewInput.fill("TokenAlphaGuide");
      await page.getByTestId("btn-mcp-preview-search").click();
      await expect(page.getByTestId("mcp-preview-empty")).toBeVisible();
      await expect(page.getByTestId(`mcp-preview-item-${guidePassageId}`)).toHaveCount(0);

      // 重开开关并新增排除目录 allowed/：试查与原段摘要均立即不可见且绝不残留旧摘要
      await exposureSwitch.click();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(API_PATHS.SETTINGS_ACCESS_POLICY) &&
            res.request().method() === "PATCH",
        ),
        page.getByTestId("btn-save-mcp-passage-exposure").click(),
      ]);
      await addIgnorePathViaApi(stack.apiBaseUrl, stack.vault, { path_prefix: "allowed/" });
      await page.getByTestId("btn-mcp-preview-search").click();
      await expect(page.getByTestId("mcp-preview-empty")).toBeVisible();

      const excludedSummaryRes = await fetch(
        `${stack.apiBaseUrl}${apiPathHelpers.passageSummary(guidePassageId)}`,
      );
      expect(excludedSummaryRes.status).toBe(200);
      const excludedSummary = ContextLayerSummarySchema.parse(await excludedSummaryRes.json());
      expect(excludedSummary.status).toBe("no_match");
      expect(excludedSummary.l0).toBeNull();
      expect(excludedSummary.l1_facts).toEqual([]);

      // 恢复 allowed/ 为开放授权状态，供接下来验证切库 A→B→A 隔离
      await removeIgnorePathViaApi(stack.apiBaseUrl, stack.vault, { path_prefix: "allowed/" });
      await page.goto(`${stack.webBaseUrl}/#/settings/mcp`, { waitUntil: "networkidle" });
      await expect(page.getByTestId("mcp-passage-exposure-switch")).toHaveAttribute(
        "aria-checked",
        "true",
      );

      // 4. 切库 A → B → A 隔离
      const regRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.LIBRARIES}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ root_path: vaultB.realDir, display_name: "Vault B" }),
      });
      expect(regRes.status).toBe(201);
      const regJson = (await regRes.json()) as {
        library: { id: string };
        active_library_id: string;
      };
      const libAId = regJson.active_library_id;
      const libBId = regJson.library.id;

      await page.getByTestId("library-switcher-trigger").click();
      await page.getByTestId(`library-option-${libBId}`).click();
      await expect(page.getByTestId("library-switcher-trigger")).toContainText("Vault B");

      await page.goto(`${stack.webBaseUrl}/#/settings/mcp`, { waitUntil: "networkidle" });
      await expect(page.getByTestId("mcp-passage-exposure-switch")).toHaveAttribute(
        "aria-checked",
        "false",
      );
      await page.getByTestId("mcp-preview-query-input").fill("TokenAlphaGuide");
      await page.getByTestId("btn-mcp-preview-search").click();
      await expect(page.getByTestId("mcp-preview-empty")).toBeVisible();

      const crossVaultSummaryRes = await fetch(
        `${stack.apiBaseUrl}${apiPathHelpers.passageSummary(guidePassageId)}`,
      );
      expect(crossVaultSummaryRes.status).toBe(200);
      const crossSummary = ContextLayerSummarySchema.parse(await crossVaultSummaryRes.json());
      expect(crossSummary.status).toBe("no_match");

      // 切回库 A 恢复原态
      await page.getByTestId("library-switcher-trigger").click();
      await page.getByTestId(`library-option-${libAId}`).click();
      await expect(page.getByTestId("library-switcher-trigger")).toContainText(stack.vault.name);
      await page.goto(`${stack.webBaseUrl}/#/settings/mcp`, { waitUntil: "networkidle" });
      await expect(page.getByTestId("mcp-passage-exposure-switch")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await page.getByTestId("mcp-preview-query-input").fill("TokenAlphaGuide");
      await page.getByTestId("btn-mcp-preview-search").click();
      await expect(page.getByTestId(`mcp-preview-item-${guidePassageId}`)).toBeVisible();
    } finally {
      await stack.stop();
      await mockAi.stop();
      vaultB.cleanup();
      fs.rmSync(regDir, { recursive: true, force: true });
    }
  });

  test("整包备份不含 vectors.sqlite 且恢复后清理派生缓存不残留过期摘要", async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const mockAi = await startV38MockAiServer();
    const stack = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      seedExcludedNoise: false,
      prepareVault: (dir) => {
        writeTextFile(dir, "docs/keep.md", "# 公开记录\n\n正常公开笔记内容。\n");
        writeTextFile(dir, "secret/hidden.md", "# 敏感记录\n\nTokenHiddenBackup：保密内容。\n");
      },
    });

    try {
      // 1. 排除 secret/ 时生成整包备份，校验归档不含 .cheeses/vectors.sqlite
      await addIgnorePathViaApi(stack.apiBaseUrl, stack.vault, { path_prefix: "secret/" });
      await page.goto(`${stack.webBaseUrl}/#/settings/backup`, { waitUntil: "networkidle" });
      const downloadPromise = page.waitForEvent("download", { timeout: 15_000 });
      await page.getByTestId("btn-backup-export").click();
      const archive = await downloadPromise;
      const archiveFile = testInfo.outputPath(archive.suggestedFilename());
      await archive.saveAs(archiveFile);

      const archiveEntries: string[] = [];
      await tar.list({
        file: archiveFile,
        strict: true,
        onReadEntry: (entry) => {
          archiveEntries.push(entry.path);
        },
      });
      expect(archiveEntries.some((p) => p.includes("vectors.sqlite"))).toBe(false);

      // 2. 临时移出排除并生成 secret/hidden.md 的向量与 L0/L1 摘要缓存
      await removeIgnorePathViaApi(stack.apiBaseUrl, stack.vault, { path_prefix: "secret/" });
      await fetch(`${stack.apiBaseUrl}${API_PATHS.SETTINGS_AI_MODELS}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          default_model: { base_url: mockAi.baseUrl, model: "mock-chat", api_key: "k" },
          overrides: { embedding: { base_url: mockAi.baseUrl, model: "mock-embed", api_key: "k" } },
          embedding_index_enabled: true,
        }),
      });
      await fetch(`${stack.apiBaseUrl}${API_PATHS.SETTINGS_SUMMARY_CONSENT_ENABLE}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ local_dir_prefixes: [] }),
      });
      await scanLibraryViaApi(stack.apiBaseUrl);
      await waitForSummaryQueueSettled(stack.apiBaseUrl);
      const hiddenPassageId = await findPassageId(stack.apiBaseUrl, "TokenHiddenBackup");

      const beforeRestoreRes = await fetch(
        `${stack.apiBaseUrl}${apiPathHelpers.passageSummary(hiddenPassageId)}`,
      );
      expect(ContextLayerSummarySchema.parse(await beforeRestoreRes.json()).status).toBe("ready");

      // 3. 通过设置页执行恢复，核验 secret/hidden.md 的向量与摘要派生缓存已清理
      await page.getByTestId("backup-restore-file-input").setInputFiles(archiveFile);
      await page.getByTestId("btn-backup-check").click();
      await expect(page.getByTestId("backup-check-result")).toBeVisible();
      await page.getByTestId("btn-backup-run").click();
      await page.getByRole("button", { name: "执行恢复" }).click();
      await expect(page.getByTestId("backup-run-result")).toBeVisible();

      const afterRestoreRes = await fetch(
        `${stack.apiBaseUrl}${apiPathHelpers.passageSummary(hiddenPassageId)}`,
      );
      const afterRestore = ContextLayerSummarySchema.parse(await afterRestoreRes.json());
      expect(afterRestore.status).toBe("no_match");
      expect(afterRestore.l0).toBeNull();

      const db = new BetterSqlite3(path.join(stack.vault.realDir, ".cheeses/vectors.sqlite"), {
        readonly: true,
      });
      try {
        const sumTotalRow = db.prepare("SELECT COUNT(*) AS cnt FROM passage_summaries").get() as {
          cnt: number;
        };
        const embTotalRow = db.prepare("SELECT COUNT(*) AS cnt FROM passage_embeddings").get() as {
          cnt: number;
        };
        expect(sumTotalRow.cnt).toBe(0);
        expect(embTotalRow.cnt).toBe(0);
      } finally {
        db.close();
      }
    } finally {
      await stack.stop();
      await mockAi.stop();
    }
  });

  test("重启 interrupted 不偷跑与设置页手动续跑", async ({ page }) => {
    test.setTimeout(90_000);
    const mockAi = await startV38MockAiServer();
    const seedVault = createIsolatedVault({
      seedNotes: false,
      seedInitialConcept: false,
      seedExcludedNoise: false,
    });
    writeTextFile(
      seedVault.dir,
      "notes/resume.md",
      "# 续跑测试\n\n重启后中断任务不偷跑，等待手动点击继续更新。\n",
    );

    let stack: IsolatedFullStackHandle | undefined;
    try {
      const server1 = await startIsolatedServer({ vaultDir: seedVault.dir });
      try {
        await scanLibraryViaApi(server1.baseUrl);
        await fetch(`${server1.baseUrl}${API_PATHS.SETTINGS_AI_MODELS}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            default_model: { base_url: mockAi.baseUrl, model: "mock-chat", api_key: "k" },
          }),
        });
        await fetch(`${server1.baseUrl}${API_PATHS.SETTINGS_SUMMARY_CONSENT_ENABLE}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ local_dir_prefixes: [] }),
        });
      } finally {
        await server1.stop();
      }

      // 在 .cheeses/vectors.sqlite 注入一条 running 态 summary_jobs 记录（此时 notes/resume.md 尚未生成摘要）
      const seedDb = new BetterSqlite3(path.join(seedVault.realDir, ".cheeses/vectors.sqlite"));
      try {
        const injectedAt = new Date().toISOString();
        seedDb
          .prepare(
            `INSERT INTO summary_jobs (
              job_id, status, trigger_kind, model_id, prompt_ver,
              total_count, processed_count, failed_count, last_error,
              started_at, updated_at, finished_at
            ) VALUES (?, 'running', 'manual', 'mock-chat', 'v3.8-summary-1', 1, 0, 0, NULL, ?, ?, NULL)`,
          )
          .run("injected-running-job", injectedAt, injectedAt);
        seedDb.pragma("wal_checkpoint(TRUNCATE)");
      } finally {
        seedDb.close();
      }

      const callsBeforeRestart = mockAi.chatCallCount();
      expect(callsBeforeRestart).toBe(0);
      stack = await startIsolatedFullStack({
        seedNotes: false,
        seedInitialConcept: false,
        seedExcludedNoise: false,
        prepareVault: (dir) => {
          fs.cpSync(seedVault.realDir, dir, { recursive: true });
        },
      });

      // 重启后启动清扫将其标为 interrupted，且 boot 扫描绝不自动偷跑
      const statusRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.SUMMARY_QUEUE_STATUS}`);
      expect(statusRes.status).toBe(200);
      const statusAfterBoot = SummaryQueueStatusSchema.parse(await statusRes.json());
      expect(statusAfterBoot.state).toBe("interrupted");
      expect(statusAfterBoot.interrupted_count).toBeGreaterThanOrEqual(1);
      expect(statusAfterBoot.can_resume).toBe(true);
      expect(mockAi.chatCallCount()).toBe(0);

      await page.goto(`${stack.webBaseUrl}/#/settings/ai-discovery`, { waitUntil: "networkidle" });
      const interruptedAlert = page.getByTestId("summary-queue-interrupted");
      await expect(interruptedAlert).toBeVisible();
      await expect(interruptedAlert).toContainText(
        "上次重启时有未完成的更新任务，已暂停等待手动继续",
      );

      const [resumeRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(API_PATHS.SUMMARY_QUEUE_RUN) && res.request().method() === "POST",
        ),
        page.getByTestId("btn-resume-summary-queue").click(),
      ]);
      expect(resumeRes.status()).toBe(200);
      const resumeJson = (await resumeRes.json()) as { accepted: boolean };
      expect(resumeJson.accepted).toBe(true);

      await expect(page.getByTestId("summary-queue-idle")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId("summary-queue-idle")).toContainText("已完成（1 / 1）");
      expect(mockAi.chatCallCount()).toBeGreaterThan(callsBeforeRestart);
    } finally {
      if (stack) await stack.stop();
      seedVault.cleanup();
      await mockAi.stop();
    }
  });
});
