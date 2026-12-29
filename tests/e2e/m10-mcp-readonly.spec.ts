import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import {
  API_PATHS,
  DEFAULT_DOMAIN_ID,
  DomainWriteResponseSchema,
  MCP_TOOL_NAMES,
  McpTokenCreatedResponseSchema,
  apiPathHelpers,
} from "../../packages/shared/src/index.js";
import {
  type IsolatedFullStackHandle,
  appToast,
  expect,
  startIsolatedFullStack,
  test,
} from "./browser-helpers.js";
import { createConceptViaApi, scanLibraryViaApi } from "./fixtures.js";

/**
 * M10 浏览器级 E2E（剧本 13，GitHub #13 / #28，AC-R10-01~04 / EC-15）：
 * 设置 →「MCP」子页挂出（侧栏顺序：知识域/隐私保护/模型/语义编译/MCP/运行日志）→
 * 接入概览（开放域数/概念数/7 只读工具清单/脱敏令牌）→ 复制配置（剪贴板内嵌真实令牌，
 * 复制即可用）→ 重置令牌 Popconfirm（旧配置立即失效实测）→ 单行可答性预检试测三态展示
 * （covered / partial / uncovered，私有域主题未命中且不泄露）→ 切「运行日志」按 MCP
 * 类别筛选可见记账行。
 *
 * Web 挂点（Agent-Web M10 实际产出，实测对齐）：
 * - SettingsLayout `settings-menu` 下 `settings-menu-{zones|privacy|models|ai-discovery|mcp|logs}`；
 * - McpPanel `settings-mcp-panel` / `mcp-overview-stats` / `mcp-domains-count` /
 *   `mcp-concepts-count` / `mcp-tool-item[data-tool]` / `mcp-token-masked` /
 *   `mcp-copy-token` / `mcp-copy-config` / `mcp-reset-token`（Popconfirm okText=重置）/
 *   `mcp-check-input` / `mcp-check-result` / `mcp-check-status[data-status]` /
 *   `mcp-check-matched` / `mcp-check-missing`；
 * - LogsPanel `audit-category-filter`（Segmented 含 MCP）+ `audit-log-item[data-category]`。
 * 双协议真机断言（stdio/HTTP 七工具、403/401 网关门、total 0 泄露）由
 * tests/e2e/mcp-protocols.test.ts 覆盖；本 spec 专注设置页 UI 剧本 13①④。
 */

/** 预检三态问题集（与 API 套件同构词元：zetaflow 授权 / fibonacciq 缺失 / obsidianvault 私有）。 */
const QUESTION_COVERED = "Zetaflow Engine";
const QUESTION_PARTIAL = "Zetaflow Engine fibonacciq";
const QUESTION_UNCOVERED = "Obsidianvault Ledger";

function writeNote(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

/** 隔离 API 交叉核对辅助（fetch + 路径泄露红线之外按载荷槽位专项放行 MCP 配置）。 */
async function fetchIsolatedJson<T>(
  stack: IsolatedFullStackHandle,
  routePath: string,
  parse: (raw: unknown) => T,
  init?: { method?: "POST" | "PATCH" | "DELETE"; body?: unknown },
): Promise<T> {
  const res = await fetch(`${stack.apiBaseUrl}${routePath}`, {
    method: init?.method ?? "GET",
    headers: init?.body === undefined ? undefined : { "content-type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(15_000),
  });
  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(
      `${init?.method ?? "GET"} ${routePath} 失败: HTTP ${res.status}: ${rawText.slice(0, 300)}`,
    );
  }
  return parse(JSON.parse(rawText));
}

/** 单行可答性预检：填问题 → 点「试测」→ 断言三态标签与数据状态。 */
async function runPrecheck(
  page: Page,
  question: string,
  expectedStatus: "covered" | "partial" | "uncovered",
): Promise<void> {
  await page.getByRole("tab", { name: "检索测试", exact: true }).click();
  // v3.11 W3：概念命中测试已合并进「检索测试」卡的「概念」模式
  const card = page.getByTestId("mcp-preview-query-card");
  await card.getByTestId("mcp-test-mode-switch").getByText("概念").click();
  await card.getByTestId("mcp-preview-query-input").fill(question);
  await card.getByTestId("btn-mcp-preview-search").click();
  const status = card.getByTestId("mcp-check-status");
  await expect(status).toBeVisible();
  await expect(status).toHaveAttribute("data-status", expectedStatus);
}

test.describe("cheeses v1.0 M10 浏览器级 E2E（剧本 13：设置 → MCP 子页与三态预检）", () => {
  test("M10-B1 剧本 13：MCP 子页挂出 → 接入概览 → 复制配置 → 重置令牌 Popconfirm（旧配置立即失效）→ 预检三态 → 运行日志 MCP 记账 (AC-R10-01/02 / EC-15)", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const stack = await startIsolatedFullStack();
    try {
      // --- 播种：授权域 + 2 个授权概念（zetaflow 词元）+ 私有概念（默认域） ---
      writeNote(
        stack.vault.dir,
        "notes/zetaflow-engine.md",
        [
          "# Zetaflow Engine",
          "",
          "Zetaflow Engine 是一套面向本机知识工作流的检索编排器。",
          "",
        ].join("\n"),
      );
      await scanLibraryViaApi(stack.apiBaseUrl);
      // v1.3（ADR-073）：域纯语义化（无授权字段）；MCP 开放范围改由设置页
      // 「开放范围」卡原地 Checkbox 勾选（写 access_policy.mcp_exposure）
      const domain = await fetchIsolatedJson(
        stack,
        API_PATHS.DOMAINS,
        DomainWriteResponseSchema.parse,
        {
          method: "POST",
          body: {
            name: "工程笔记",
            description: "M10 主题域",
            color: "sky",
          },
        },
      );
      const conceptA = await createConceptViaApi(stack.apiBaseUrl, {
        name: "Zetaflow Engine",
        aliases: ["Zetaflow 引擎"],
        summary: "面向本机知识工作流的检索编排器。",
        key_points: ["顺序写盘索引支撑毫秒级定位"],
        domain_ids: [domain.domain.id],
      });
      void conceptA;
      await createConceptViaApi(stack.apiBaseUrl, {
        name: "Zetaflow Alliance",
        aliases: ["Zetaflow 联盟"],
        summary: "围绕检索编排的互操作约定集合。",
        key_points: ["联盟约定以显式关系登记"],
        domain_ids: [domain.domain.id],
      });
      await createConceptViaApi(stack.apiBaseUrl, {
        name: "Obsidianvault Ledger",
        summary: "本机私密台账概念（默认域，不对 AI/MCP 开放）。",
        key_points: ["私密台账仅限本机所有者"],
        domain_ids: [DEFAULT_DOMAIN_ID],
      });
      void conceptA;

      await page.goto(`${stack.webBaseUrl}#/settings`, { waitUntil: "networkidle" });

      // ① 设置侧栏顺序（v3.10 W2）：模型与索引 / 隐私保护 / MCP / 账号与组织 / 备份与恢复 / 运行日志
      const menu = page.getByTestId("settings-menu");
      await expect(menu).toBeVisible();
      await expect(menu.locator('[data-testid^="settings-menu-"]')).toHaveText([
        "模型与索引",
        "隐私保护",
        "MCP",
        "账号与组织",
        "备份与恢复",
        "运行日志",
      ]);

      // ② 进入 MCP 子页：v1.3 开放范围默认 Fail-Closed（0 域 0 概念）；恰 7 只读工具。
      // M18 换壳适配：页面内会变更游标的交互（开放范围勾选 PATCH）移到令牌一次性弹窗
      // 交互之后——changes-poller 观察到游标增量会重挂面板并吞掉一次性明文弹窗
      await page.getByTestId("settings-menu-mcp").click();
      await expect(page.getByTestId("settings-mcp-panel")).toBeVisible();
      await expect(page.getByTestId("mcp-scope-card")).toBeVisible();
      await expect(page.getByTestId("mcp-domains-count")).toContainText("0");
      await expect(page.getByTestId("mcp-concepts-count")).toContainText("0");
      const domainCheckbox = page.getByTestId(`mcp-domain-checkbox-${domain.domain.id}`);
      await expect(domainCheckbox).toBeVisible();
      // AntD v6：data-testid 落在 checkbox 的 <input> 本体上，直接断言/点击即可
      await expect(domainCheckbox).not.toBeChecked();
      // 开放范围卡原地勾选（剧本 13①）：PATCH access_policy 实时刷新 0 域/0 概念 → 1 域/2 概念
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes("/api/settings/access-policy") && res.request().method() === "PATCH",
        ),
        domainCheckbox.click(),
      ]);
      await expect(page.getByTestId("mcp-domains-count")).toContainText("1");
      await expect(page.getByTestId("mcp-concepts-count")).toContainText("2");
      await page.getByRole("tab", { name: "运行与工具", exact: true }).click();
      // ADR-066：工具清单默认折叠（forceRender 渲染 DOM），断言存在性而非可见性
      const toolItems = page.getByTestId("mcp-tool-item");
      await expect(toolItems).toHaveCount(MCP_TOOL_NAMES.length);
      for (const toolName of MCP_TOOL_NAMES) {
        await expect(
          page.locator(`[data-testid="mcp-tool-item"][data-tool="${toolName}"]`),
        ).toHaveCount(1);
      }
      await expect(page.getByTestId("mcp-tools-collapse")).toBeVisible();
      await expect(
        page.locator('[data-testid="mcp-tool-item"][data-tool="ask_question"]'),
      ).toHaveCount(0);

      // ③（M18 换壳适配）令牌面：M10 旧「脱敏展示/复制配置/重置」UI 已退役为命名令牌卡
      //（M18 spec C/D/E 段已覆盖新卡 UI 与签发→吊销生命周期）。此处以 API 面等价锁定
      // M18 网关语义：Owner 签发命名令牌（域子集覆盖开放域）→ 网关 200（复制即可用）
      // → 单独吊销 → 立即 401 严拒不降级（EC-15/M18）。legacy 本机令牌打网关恒 401。
      const namedRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.MCP_TOKENS}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "M10-B1 对照令牌",
          scoped_domain_ids: [domain.domain.id],
        }),
        signal: AbortSignal.timeout(20_000),
      });
      expect(namedRes.status, "命名令牌签发必须 200").toBe(200);
      const namedCreated = McpTokenCreatedResponseSchema.parse(await namedRes.json());
      const plainToken = namedCreated.token;

      // 新签命名令牌打 /mcp initialize 必须 200（复制即可用的正向实证）
      const freshRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.MCP_HTTP_ENDPOINT}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${plainToken}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "cheeses-e2e-browser", version: "1.0.0" },
          },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      expect(freshRes.status, "新签命名令牌访问 /mcp 必须 200").toBe(200);

      // ④ 单行命中测试三态：covered / partial / uncovered（私有域主题未命中不泄露）
      await runPrecheck(page, QUESTION_COVERED, "covered");
      await expect(page.getByTestId("mcp-check-matched")).toContainText("Zetaflow Engine");
      await runPrecheck(page, QUESTION_PARTIAL, "partial");
      await expect(page.getByTestId("mcp-check-missing")).toContainText("fibonacciq");
      await runPrecheck(page, QUESTION_UNCOVERED, "uncovered");
      await expect(page.getByTestId("mcp-check-matched")).toHaveCount(0);

      // ⑤ 单独吊销该令牌（不影响其他令牌）→ 旧令牌打网关立即 401 严拒不降级（EC-15/M18）
      const revokeRes = await fetch(
        `${stack.apiBaseUrl}${apiPathHelpers.mcpTokenById(namedCreated.info.token_id)}`,
        { method: "DELETE", signal: AbortSignal.timeout(20_000) },
      );
      expect(revokeRes.status, "命名令牌吊销必须 200").toBe(200);

      const staleRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.MCP_HTTP_ENDPOINT}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${plainToken}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "cheeses-e2e-browser", version: "1.0.0" },
          },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      expect(staleRes.status, "吊销后令牌访问 /mcp 必须 401").toBe(401);

      // ⑥ 切「运行日志」按 MCP 类别筛选：可见 mcp_query 记账行（预检与 401 尝试均记账）
      await page.getByTestId("settings-menu-logs").click();
      await expect(page.getByTestId("audit-category-filter")).toBeVisible();
      await page
        .getByTestId("audit-category-filter")
        .getByText("MCP 访问", { exact: true })
        .click();
      const mcpRows = page.locator('[data-testid="audit-log-item"][data-category="mcp_query"]');
      await expect(mcpRows.first()).toBeVisible();
      expect(await mcpRows.count()).toBeGreaterThanOrEqual(1);
    } finally {
      await stack.stop();
    }
  });
});

test("v3.12 W2 片段按行定位原文、页内返回与浏览器后退复核重查及撤权清空", async ({ page }) => {
  test.setTimeout(180_000);
  const stack = await startIsolatedFullStack();
  try {
    writeNote(
      stack.vault.dir,
      "guides/retrieval-note.md",
      [
        "# Retrieval Note",
        "",
        "第一段：背景说明与索引预热。",
        "",
        "第二段：使用 QuasarVectorMerge 完成跨段向量归并。",
        "",
        "第三段：补充验证与边界收敛。",
        "",
      ].join("\n"),
    );
    await scanLibraryViaApi(stack.apiBaseUrl);

    await page.goto(`${stack.webBaseUrl}#/settings/mcp`, { waitUntil: "networkidle" });
    await expect(page.getByTestId("settings-mcp-panel")).toBeVisible();

    // 1. 开启目录原段授权开关，勾选 guides 目录并保存
    const exposureCard = page.getByTestId("mcp-passage-exposure-card");
    await expect(exposureCard).toBeVisible();
    const exposureSwitch = page.getByTestId("mcp-passage-exposure-switch");
    await expect(exposureSwitch).toHaveAttribute("aria-checked", "false");
    await exposureSwitch.click();
    await expect(exposureSwitch).toHaveAttribute("aria-checked", "true");

    const guidesCheckbox = page
      .getByTestId("mcp-exposure-dir-guides")
      .locator("xpath=ancestor::div[contains(@class,'ant-tree-treenode')]//span[@role='checkbox']");
    await guidesCheckbox.click();

    const [savePolicyRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes(API_PATHS.SETTINGS_ACCESS_POLICY) &&
          (res.request().method() === "PATCH" || res.request().method() === "POST"),
      ),
      page.getByTestId("btn-save-mcp-passage-exposure").click(),
    ]);
    expect(savePolicyRes.ok()).toBe(true);
    await page.getByRole("tab", { name: "检索测试", exact: true }).click();

    // 2. 在「检索测试」卡输入 QuasarVectorMerge 并检索，断言命中按钮可见且含行号
    const previewInput = page.getByTestId("mcp-preview-query-input");
    await previewInput.fill("QuasarVectorMerge");
    await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/mcp/preview-query") && res.request().method() === "POST",
      ),
      page.getByTestId("btn-mcp-preview-search").click(),
    ]);

    const openBtn = page.locator('[data-testid^="mcp-preview-open-"]').first();
    await expect(openBtn).toBeVisible();
    const hitCard = page.locator('[data-testid^="mcp-preview-item-"]').first();
    await expect(hitCard).toContainText(/第\s*\d+(?:–\d+)?\s*行/);

    // 3. 修改输入框为未提交草稿，点击命中按钮跳转原文页（带 line= 参数）
    await previewInput.fill("未提交草稿词");
    await openBtn.click();
    await expect(page).toHaveURL(/#\/sources\/.+[?&]line=\d+/);
    const returnBtn = page.getByTestId("btn-return-mcp-test");
    await expect(returnBtn).toBeVisible();
    await expect(returnBtn).toContainText("返回检索测试");

    // 4. 点击页内「返回检索测试」：自动以原提交词重查 1 次、保留草稿词、焦点回到命中按钮
    let requeryCount = 0;
    const requeryQueries: Array<string | undefined> = [];
    const onRequest = (req: {
      url: () => string;
      method: () => string;
      postDataJSON: () => unknown;
    }) => {
      if (req.url().includes("/api/mcp/preview-query") && req.method() === "POST") {
        requeryCount += 1;
        const body = req.postDataJSON() as { query?: string } | null;
        requeryQueries.push(body?.query);
      }
    };
    page.on("request", onRequest);
    await page.route(
      "**/api/mcp/preview-query",
      async (route) => {
        await page.getByTestId("mcp-preview-query-input").waitFor({ state: "visible" });
        await route.continue();
      },
      { times: 1 },
    );
    const [returnRequeryRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/mcp/preview-query") && res.request().method() === "POST",
      ),
      returnBtn.click(),
      page.getByRole("tab", { name: "检索测试", exact: true }).click(),
    ]);
    page.off("request", onRequest);

    expect(returnRequeryRes.ok()).toBe(true);
    expect(requeryCount).toBe(1);
    expect(requeryQueries[0]).toBe("QuasarVectorMerge");
    await expect(page).toHaveURL(/#\/settings\/mcp/);
    await expect(page.getByTestId("mcp-preview-query-input")).toHaveValue("未提交草稿词");
    const restoredOpenBtn = page.locator('[data-testid^="mcp-preview-open-"]').first();
    await expect(restoredOpenBtn).toBeVisible();
    await expect(restoredOpenBtn).toBeFocused();

    // 5. 再次进入原文页并通过浏览器后退返回，断言同样触发重查并展示命中
    await restoredOpenBtn.click();
    await expect(page).toHaveURL(/#\/sources\/.+[?&]line=\d+/);
    await expect(page.getByTestId("btn-return-mcp-test")).toBeVisible();

    const [goBackRequeryRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/mcp/preview-query") && res.request().method() === "POST",
      ),
      page.goBack(),
    ]);
    await page.getByRole("tab", { name: "检索测试", exact: true }).click();
    expect(goBackRequeryRes.ok()).toBe(true);
    await expect(page).toHaveURL(/#\/settings\/mcp/);
    await expect(page.locator('[data-testid^="mcp-preview-open-"]').first()).toBeVisible();

    // 6. 关闭目录原段授权开关并保存，断言检索结果立即清空
    await page.getByRole("tab", { name: "授权范围", exact: true }).click();
    await exposureSwitch.click();
    await expect(exposureSwitch).toHaveAttribute("aria-checked", "false");
    const [revokePolicyRes] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url().includes(API_PATHS.SETTINGS_ACCESS_POLICY) &&
          (res.request().method() === "PATCH" || res.request().method() === "POST"),
      ),
      page.getByTestId("btn-save-mcp-passage-exposure").click(),
    ]);
    expect(revokePolicyRes.ok()).toBe(true);
    await page.getByRole("tab", { name: "检索测试", exact: true }).click();
    await expect(page.locator('[data-testid^="mcp-preview-open-"]')).toHaveCount(0);
  } finally {
    await stack.stop();
  }
});
