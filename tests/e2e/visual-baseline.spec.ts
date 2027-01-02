import { API_PATHS, DEFAULT_DOMAIN_ID } from "../../packages/shared/src/index.js";
import { expect, navigateToView, test } from "./browser-helpers.js";
import {
  type IsolatedFullStackHandle,
  scanLibraryViaApi,
  startIsolatedFullStack,
  writeTextFile,
} from "./fixtures.js";

/**
 * 核心 5 主视图视觉基线回归（ADR-101 / docs/UI-CHECKLIST.md #24）：
 * 锁定「搜索 / 数据源 / 概念库 / 图谱 / 设置（MCP）」五个主视图的浅色视觉基线，防止后续改动
 * 造成间距塌陷、字号漂移或彩底回潮；更新基线须在当期版本单登记并执行
 * `pnpm exec playwright test -c tests/e2e/playwright.config.ts tests/e2e/visual-baseline.spec.ts --update-snapshots`。
 */
test.describe("5 core views visual baseline (ADR-101)", () => {
  let stack: IsolatedFullStackHandle | undefined;

  test.beforeAll(async () => {
    stack = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      seedExcludedNoise: false,
      authMode: "disabled_local_only",
    });
    writeTextFile(
      stack.vault.dir,
      "notes/baseline.md",
      "# 视觉基线笔记\n\n包含 [[本体治理]] 概念。\n",
    );
    await scanLibraryViaApi(stack.apiBaseUrl);
    await fetch(`${stack.apiBaseUrl}${API_PATHS.CONCEPTS}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "本体治理",
        aliases: [],
        summary: "视觉基线回归用概念示例。",
        key_points: ["锁定 5 主视图基线"],
        tags: ["架构"],
        properties: {},
        domain_ids: [DEFAULT_DOMAIN_ID],
      }),
    });
  });

  test.afterAll(async () => {
    if (stack) {
      await stack.stop();
      stack = undefined;
    }
  });

  test("locks visual snapshots for search, sources, glossary, graph, and settings MCP views", async ({
    page,
  }) => {
    if (!stack) {
      throw new Error("Isolated stack failed to start");
    }

    // 1. 数据源（收件箱总览）
    await page.goto(`${stack.webBaseUrl}/#/sources`, { waitUntil: "networkidle" });
    await expect(page.getByTestId("documents-view")).toBeVisible();
    await expect(page.getByText("已索引文档")).toBeVisible();
    if (process.platform === "darwin") {
      await expect(page).toHaveScreenshot("view-sources.png", {
        animations: "disabled",
        maxDiffPixelRatio: 0.02,
      });
    }

    // 2. 概念库（Glossary 分组视图）
    await navigateToView(page, "概念库");
    await expect(page.getByTestId("glossary-tree-all")).toBeVisible();
    if (process.platform === "darwin") {
      await expect(page).toHaveScreenshot("view-glossary.png", {
        animations: "disabled",
        maxDiffPixelRatio: 0.02,
      });
    }

    // 3. 图谱
    await navigateToView(page, "图谱");
    await expect(page.getByTestId("graph-canvas-bg")).toBeVisible();
    if (process.platform === "darwin") {
      await expect(page).toHaveScreenshot("view-graph.png", {
        animations: "disabled",
        maxDiffPixelRatio: 0.03,
      });
    }

    // 4. 设置 → MCP（默认快速接入页；另核高级与运行页签可达）
    await page.goto(`${stack.webBaseUrl}/#/settings/mcp`, { waitUntil: "networkidle" });
    await expect(page.getByTestId("settings-mcp-panel")).toBeVisible();
    await expect(page.getByTestId("mcp-3step-guide")).toBeVisible();
    await expect(page.getByTestId("mcp-tokens-card")).toBeVisible();
    await expect(page.getByTestId("mcp-preview-query-card")).toBeVisible();
    if (process.platform === "darwin") {
      await expect(page).toHaveScreenshot("view-settings-mcp.png", {
        animations: "disabled",
        maxDiffPixelRatio: 0.02,
      });
    }
    await page.getByRole("tab", { name: "高级与运行" }).click();
    await expect(page.getByTestId("mcp-scope-card")).toBeVisible();
    await expect(page.getByTestId("mcp-quick-connect-card")).toBeVisible();

    // 5. 搜索工作台（v3.6 M37 新增第一主入口）
    await page.goto(`${stack.webBaseUrl}/#/search?q=${encodeURIComponent("视觉基线")}`, {
      waitUntil: "networkidle",
    });
    await expect(page.getByTestId("search-workbench-view")).toBeVisible();
    await expect(page.getByTestId("search-passages-section")).toBeVisible();
    if (process.platform === "darwin") {
      await expect(page).toHaveScreenshot("view-search.png", {
        animations: "disabled",
        maxDiffPixelRatio: 0.02,
      });
    }
  });
});
