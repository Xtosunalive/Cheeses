import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import {
  API_PATHS,
  DEFAULT_DOMAIN_ID,
  DomainWriteResponseSchema,
  MCP_TOOL_NAMES,
  type McpConnectionInfoResponse,
  McpConnectionInfoResponseSchema,
  maskBearerToken,
} from "../../packages/shared/src/index.js";
import {
  type IsolatedFullStackHandle,
  appToast,
  expect,
  startIsolatedFullStack,
  test,
} from "./browser-helpers.js";
import { assertNoPathLeakage, createConceptViaApi, scanLibraryViaApi } from "./fixtures.js";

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

/**
 * MCP 管理端点专项读取（与 API 套件 fetchMcpConfigPayload 同构）：connection-info 是
 * 「复制即可用」运行时载荷，按契约内嵌宿主机绝对路径与明文令牌，走专项槽位放行而非
 * 全量路径红线；其余载荷必须 0 库路径泄露。
 */
async function fetchMcpConnectionInfo(
  stack: IsolatedFullStackHandle,
): Promise<McpConnectionInfoResponse> {
  const res = await fetch(`${stack.apiBaseUrl}${API_PATHS.MCP_CONNECTION_INFO}`, {
    signal: AbortSignal.timeout(15_000),
  });
  const rawText = await res.text();
  expect(res.status, "connection-info 必须 200").toBe(200);
  const parsed = McpConnectionInfoResponseSchema.safeParse(JSON.parse(rawText));
  const info = parsed.success ? parsed.data : undefined;
  expect(parsed.success, `connection-info 不符合共享契约: ${rawText.slice(0, 200)}`).toBe(true);
  assertNoPathLeakage(
    JSON.stringify({
      token_masked: info?.token_masked,
      http_config: info?.http_config,
      authorized_domains_count: info?.authorized_domains_count,
      authorized_concepts_count: info?.authorized_concepts_count,
      tools: info?.tools,
    }),
    stack.vault,
    "connection-info（stdio 工具链槽位之外的载荷）",
  );
  return info!;
}

/** 单行可答性预检：填问题 → 点「试测」→ 断言三态标签与数据状态。 */
async function runPrecheck(
  page: Page,
  question: string,
  expectedStatus: "covered" | "partial" | "uncovered",
): Promise<void> {
  // AntD Input.Search 的 data-testid 落在外层容器，实际输入框为内层 <input>；
  // AntD 对双字按钮文案自动插空格（「测试」渲染为「测 试」），按正则匹配
  await page.getByTestId("mcp-check-input").locator("input").fill(question);
  await page.getByRole("button", { name: /测\s*试/ }).click();
  const status = page.getByTestId("mcp-check-status");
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

      // ① 设置侧栏顺序（ADR-083 依赖时序）：模型 / 隐私保护 / 语义编译 / 知识域 / MCP / 运行日志
      const menu = page.getByTestId("settings-menu");
      await expect(menu).toBeVisible();
      await expect(menu.locator('[data-testid^="settings-menu-"]')).toHaveText([
        "模型",
        "隐私保护",
        "语义编译",
        "知识域",
        "MCP",
        "账号与组织",
        "备份与恢复",
        "运行日志",
      ]);

      // ② 进入 MCP 子页：v1.3 开放范围默认 Fail-Closed（0 域 0 概念），原地勾选「工程笔记」
      // 后经 PATCH access_policy 实时刷新为 1 域 / 2 概念；恰 7 只读工具 / 脱敏令牌
      await page.getByTestId("settings-menu-mcp").click();
      await expect(page.getByTestId("settings-mcp-panel")).toBeVisible();
      await expect(page.getByTestId("mcp-scope-card")).toBeVisible();
      await expect(page.getByTestId("mcp-domains-count")).toContainText("0");
      await expect(page.getByTestId("mcp-concepts-count")).toContainText("0");
      const domainCheckbox = page.getByTestId(`mcp-domain-checkbox-${domain.domain.id}`);
      await expect(domainCheckbox).toBeVisible();
      // AntD v6：data-testid 落在 checkbox 的 <input> 本体上，直接断言/点击即可
      await expect(domainCheckbox).not.toBeChecked();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes("/api/settings/access-policy") && res.request().method() === "PATCH",
        ),
        domainCheckbox.click(),
      ]);
      await expect(page.getByTestId("mcp-domains-count")).toContainText("1");
      await expect(page.getByTestId("mcp-concepts-count")).toContainText("2");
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

      // 脱敏令牌必须与 LocalOwner API 的 maskBearerToken 形态一致（UI 不展示明文）
      const infoBefore = await fetchMcpConnectionInfo(stack);
      const plainTokenBefore = infoBefore.stdio_config.env.CHEESES_MCP_BEARER_TOKEN;
      if (!plainTokenBefore || !/^[0-9a-f]{64}$/.test(plainTokenBefore)) {
        throw new Error(`stdio 配置必须内嵌 64 位 hex 明文令牌，实际: ${String(plainTokenBefore)}`);
      }
      await expect(page.getByTestId("mcp-token-masked")).toHaveText(
        maskBearerToken(plainTokenBefore),
      );

      // ③ 复制配置：剪贴板内容为可直接粘贴的客户端 JSON（内嵌当前真实令牌）
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: stack.webBaseUrl,
      });
      await page.getByTestId("mcp-copy-config").click();
      await expect(appToast(page)).toBeVisible();
      const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
      const copiedConfig = JSON.parse(clipboardText) as {
        stdio_config: McpConnectionInfoResponse["stdio_config"];
        http_config: McpConnectionInfoResponse["http_config"];
      };
      expect(copiedConfig.stdio_config.type).toBe("stdio");
      expect(copiedConfig.stdio_config.env.CHEESES_MCP_BEARER_TOKEN).toBe(plainTokenBefore);
      expect(copiedConfig.http_config.url).toContain("/mcp");
      expect(copiedConfig.http_config.headers.Authorization).toBe(`Bearer ${plainTokenBefore}`);

      // ④ 单行命中测试三态：covered / partial / uncovered（私有域主题未命中不泄露）
      await runPrecheck(page, QUESTION_COVERED, "covered");
      await expect(page.getByTestId("mcp-check-matched")).toContainText("Zetaflow Engine");
      await runPrecheck(page, QUESTION_PARTIAL, "partial");
      await expect(page.getByTestId("mcp-check-missing")).toContainText("fibonacciq");
      await runPrecheck(page, QUESTION_UNCOVERED, "uncovered");
      await expect(page.getByTestId("mcp-check-matched")).toHaveCount(0);

      // ⑤ 重置令牌 Popconfirm：明写后果 → 确认后脱敏令牌刷新，旧复制配置立即 401 失效
      await page.getByTestId("mcp-reset-token").click();
      const popconfirm = page.locator(".ant-popover").filter({ hasText: "确认重置本机令牌？" });
      await expect(popconfirm).toBeVisible();
      await popconfirm.getByRole("button", { name: /重\s*置/ }).click();
      await expect(appToast(page)).toBeVisible();

      const infoAfter = await fetchMcpConnectionInfo(stack);
      const plainTokenAfter = infoAfter.stdio_config.env.CHEESES_MCP_BEARER_TOKEN;
      if (!plainTokenAfter || !/^[0-9a-f]{64}$/.test(plainTokenAfter)) {
        throw new Error(`重置后 stdio 配置必须内嵌新明文令牌，实际: ${String(plainTokenAfter)}`);
      }
      expect(plainTokenAfter).not.toEqual(plainTokenBefore);
      await expect(page.getByTestId("mcp-token-masked")).toHaveText(
        maskBearerToken(plainTokenAfter),
      );

      // 旧复制配置（含剪贴板里的旧令牌）立即失效：HTTP 门 401 严拒不降级（EC-15）
      const staleRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.MCP_HTTP_ENDPOINT}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${plainTokenBefore}`,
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
      expect(staleRes.status, "重置后旧令牌访问 /mcp 必须 401").toBe(401);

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
