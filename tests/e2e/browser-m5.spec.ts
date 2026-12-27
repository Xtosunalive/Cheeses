import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import {
  type IsolatedFullStackHandle,
  appToast,
  expect,
  expectSyncIconRetired,
  navigateToView,
  startIsolatedFullStack,
  test,
} from "./browser-helpers.js";
import { getDocumentsTreeViaApi, getSystemStatusViaApi } from "./fixtures.js";

/**
 * ADR-054① 迁移辅助：打开 设置 → 模型、MCP 与日志（统一「运行与审计流水」卡）并停留
 * 在该面板（调用方需要回原文档视图时用 navigateToView 自行返回）。
 * 原顶栏同步胶囊已退役，sync_logs 流水查看与兜底动作在此收口。
 */
async function openAuditPanel(page: Page): Promise<void> {
  const gear = page.getByTestId("nav-settings");
  await expect(gear).toBeVisible();
  await gear.click();
  await page.mouse.move(720, 400);
  const logsMenu = page.getByTestId("settings-menu-logs");
  await expect(logsMenu).toBeVisible();
  await logsMenu.click();
  await expect(page.getByTestId("audit-logs-panel")).toBeVisible();
}

function writeNote(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

async function toggleUntilDark(page: Page): Promise<void> {
  for (let i = 0; i < 3; i++) {
    const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
    if (isDark) return;
    await page.getByTestId("action-toggle-theme").click();
  }
  await expect
    .poll(() => page.evaluate(() => document.documentElement.classList.contains("dark")), {
      timeout: 5_000,
    })
    .toBe(true);
}

test.describe("cheeses 0.2 M5 浏览器级 E2E（剧本 8：实时同步胶囊 / 合并侧栏收放 / 目录树拖拽排除与已排除目录 / 主题视觉）", () => {
  test("8. 剧本 8① 实时同步与胶囊 + 合并侧栏收放：写入笔记 ≤2s 自动入池、顶栏无扫描/重建/导入与旧黑名单弹窗、合并侧栏默认展开并可收起/展开", async ({
    page,
  }) => {
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({});
    try {
      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });

      // 合并侧栏（v3.13 W2）：默认 232px 展开、无角标；通过顶栏 btn-toggle-sidebar 可收起为 60px 并恢复，图标尺寸零跳变
      const navRail = page.getByTestId("nav-rail");
      const toggleSidebarBtn = page.getByTestId("btn-toggle-sidebar");
      await expect(navRail).toHaveAttribute("data-collapsed", "false");
      await expect(toggleSidebarBtn).toBeVisible();
      await expect(navRail.locator(".ant-badge")).toHaveCount(0);
      const firstIcon = page.getByTestId("nav-glossary").locator("svg").first();
      const expandedBox = await firstIcon.boundingBox();
      const expandedRailBox = await navRail.boundingBox();
      expect(expandedBox).not.toBeNull();
      expect(expandedRailBox).not.toBeNull();
      expect(expandedRailBox!.width).toBeGreaterThan(200);

      await toggleSidebarBtn.click();
      await expect(navRail).toHaveAttribute("data-collapsed", "true");
      await expect(page.getByTestId("merged-subnav-host")).toBeHidden();
      await page.waitForTimeout(240);
      const collapsedBox = await firstIcon.boundingBox();
      const collapsedRailBox = await navRail.boundingBox();
      expect(collapsedBox).not.toBeNull();
      expect(collapsedRailBox).not.toBeNull();
      expect(collapsedRailBox!.width).toBeLessThan(80);
      expect(Math.abs(expandedBox!.width - collapsedBox!.width)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(expandedBox!.height - collapsedBox!.height)).toBeLessThanOrEqual(0.5);

      await toggleSidebarBtn.click();
      await expect(navRail).toHaveAttribute("data-collapsed", "false");
      await expect(page.getByTestId("merged-subnav-host")).toBeVisible();

      await navigateToView(page, "数据源");
      await page.mouse.move(720, 400);

      // ADR-054①：顶栏同步图标退役，扫描/重建兜底唯一收口在设置页统一流水卡
      await expectSyncIconRetired(page);
      await expect(page.getByTestId("action-scan-library")).toHaveCount(0);
      await expect(page.getByRole("button", { name: /导入.*笔记/ })).toHaveCount(0);

      writeNote(
        stack.vault.dir,
        "notes/live-sync.md",
        ["# 实时同步笔记", "", "胶囊联动观察 [[胶囊新词]] 的自动入库。", ""].join("\n"),
      );
      await expect
        .poll(
          async () => {
            const tree = await getDocumentsTreeViaApi(stack.apiBaseUrl, stack.vault);
            return tree.items.some((d) => d.relative_path === "notes/live-sync.md");
          },
          { timeout: 2_000, intervals: [150] },
        )
        .toBe(true);
      await page.reload({ waitUntil: "networkidle" });
      await navigateToView(page, "数据源");
      await expect(
        page.locator('[data-testid="doc-tree-file"][data-doc-path="notes/live-sync.md"]'),
      ).toBeVisible();

      // ADR-054① + ADR-067：sync_logs 流水迁设置页且按通用语义拆「文件同步」卡，watcher 自动同步条目可见
      await openAuditPanel(page);
      const syncItems = page.getByTestId("audit-sync-card").getByTestId("audit-log-item");
      await expect(syncItems.first()).toBeVisible();
      await expect(syncItems.filter({ hasText: "自动同步" }).first()).toBeVisible();
      const syncCategories = new Set<string>();
      const itemCount = await syncItems.count();
      for (let i = 0; i < itemCount; i++) {
        syncCategories.add((await syncItems.nth(i).getAttribute("data-category")) ?? "");
      }
      expect(syncCategories.has("sync")).toBe(true);
      await expectSyncIconRetired(page);
    } finally {
      await stack.stop();
    }
  });

  test("9. 剧本 8② 树钻取 + 拖拽/菜单排除 + 底部默认收起「已排除目录」取消排除不吞漂移 (AC-R5-06 / AC-R1-05 / ADR-044)", async ({
    page,
  }) => {
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({});
    const vaultDir = stack.vault.dir;
    try {
      writeNote(vaultDir, "notes/tree-a.md", "# 树钻取甲\n\n双向联动样本 [[树钻取甲词]]。\n");
      writeNote(vaultDir, "notes/nested/tree-b.md", "# 树钻取乙\n\n嵌套目录对照样本。\n");
      writeNote(
        vaultDir,
        "archive/old-note.md",
        "# 归档旧笔记\n\n即将被排除的归档目录内容 [[归档旧词]]。\n",
      );
      await expect
        .poll(
          async () => {
            const tree = await getDocumentsTreeViaApi(stack.apiBaseUrl, stack.vault);
            const paths = tree.items.map((d) => d.relative_path);
            return (
              paths.includes("notes/tree-a.md") &&
              paths.includes("notes/nested/tree-b.md") &&
              paths.includes("archive/old-note.md")
            );
          },
          { timeout: 4_000, intervals: [150] },
        )
        .toBe(true);

      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
      await navigateToView(page, "数据源");
      await page.mouse.move(720, 400);

      const rowOf = (docPath: string) =>
        page.locator(`[data-testid="doc-tree-file"][data-doc-path="${docPath}"]`);
      await expect(rowOf("notes/tree-a.md")).toBeVisible();
      await expect(rowOf("notes/nested/tree-b.md")).toBeVisible();
      await expect(rowOf("archive/old-note.md")).toBeVisible();

      // 树选目录 → 树行高亮选中态；收件箱总览保持全库口径（不做目录过滤，ADR-079）
      await page.locator('[data-testid="doc-tree-dir"][data-dir-path="notes"]').click();
      await expect(
        page.locator('[data-testid="doc-tree-dir"][data-dir-path="notes"]'),
      ).toHaveAttribute("data-selected", "true");
      await expect(page.getByTestId("documents-inbox")).toBeVisible();
      await page.getByTestId("doc-tree-all").click();
      await expect(
        page.locator('[data-testid="doc-tree-dir"][data-dir-path="notes"]'),
      ).toHaveAttribute("data-selected", "false");

      // 打开嵌套文件：顶栏面包屑仅显示所属目录层级，不重复显示文件名称
      await page
        .locator('[data-testid="doc-tree-file"][data-doc-path="notes/nested/tree-b.md"]')
        .click();
      const breadcrumbs = page.getByTestId("breadcrumbs");
      await expect(breadcrumbs).toContainText("数据源");
      await expect(breadcrumbs).toContainText("notes");
      await expect(breadcrumbs).toContainText("nested");
      await expect(breadcrumbs).not.toContainText("tree-b.md");
      await page.getByTestId("doc-tree-all").click();

      // 合并侧栏支持一键收起为 60px 窄条释放阅读空间并恢复展开（v3.13 W2）
      await page.getByTestId("btn-toggle-sidebar").click();
      await expect(page.getByTestId("nav-rail")).toHaveAttribute("data-collapsed", "true");
      await expect(page.getByTestId("cheeses-doc-tree")).toBeHidden();
      await page.getByTestId("btn-toggle-sidebar").click();
      await expect(page.getByTestId("nav-rail")).toHaveAttribute("data-collapsed", "false");
      await expect(page.getByTestId("cheeses-doc-tree")).toBeVisible();

      // 底部「已排除目录」默认收起
      await expect(page.getByTestId("excluded-dirs-panel")).toHaveCount(0);

      // 方式 1：将 archive 目录直接拖拽至底部「已排除目录」放置区 → 真实发 POST /api/settings/ignore-paths 并立即移出活跃树！
      const archiveTreeNode = page.locator('[data-testid="doc-tree-dir"][data-dir-path="archive"]');
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes("/api/settings/ignore-paths") &&
            res.request().method() === "POST" &&
            res.status() === 200,
        ),
        archiveTreeNode.dragTo(page.getByTestId("excluded-dirs-dropzone")),
      ]);
      await expect(appToast(page)).toBeVisible();
      await expect(archiveTreeNode).toHaveCount(0);
      await expect(rowOf("archive/old-note.md")).toHaveCount(0);
      await expect(page.getByTestId("excluded-dirs-header")).toContainText("已排除目录（1）");

      // 已排除目录放入含 [[新双链]] 笔记 → 不入池、pending 数不增
      const pendingBefore = (await getSystemStatusViaApi(stack.apiBaseUrl, stack.vault)).counts
        .pending_concepts;
      writeNote(
        vaultDir,
        "archive/new-linked.md",
        "# 归档新笔记\n\n已排除目录新双链 [[归档新词]] 不应入池。\n",
      );
      await expect
        .poll(
          async () => {
            const tree = await getDocumentsTreeViaApi(stack.apiBaseUrl, stack.vault);
            return tree.items.some((d) => d.relative_path === "archive/new-linked.md");
          },
          { timeout: 2_000, intervals: [150] },
        )
        .toBe(false);
      const pendingAfterApi = (await getSystemStatusViaApi(stack.apiBaseUrl, stack.vault)).counts
        .pending_concepts;
      expect(pendingAfterApi).toBe(pendingBefore);
      await page.reload({ waitUntil: "networkidle" });
      await navigateToView(page, "数据源");
      await page.mouse.move(720, 400);
      await expect(rowOf("archive/new-linked.md")).toHaveCount(0);

      // 方式 2：改文触发 drifted → 经目录菜单排除 notes → 展开底部「已排除目录」点「取消排除」→ 准确恢复 drifted 不吞漂移
      const statusBeforeCycle = await getSystemStatusViaApi(stack.apiBaseUrl, stack.vault);
      fs.appendFileSync(
        path.join(vaultDir, "notes/tree-a.md"),
        "\n排除前改文：制造漂移徽标。\n",
        "utf8",
      );
      await expect
        .poll(
          async () => {
            const tree = await getDocumentsTreeViaApi(stack.apiBaseUrl, stack.vault, {
              drifted_only: true,
            });
            return tree.items.some((d) => d.relative_path === "notes/tree-a.md");
          },
          { timeout: 2_000, intervals: [150] },
        )
        .toBe(true);

      const notesDirNode = page.locator('[data-testid="doc-tree-dir"][data-dir-path="notes"]');
      await notesDirNode.hover();
      await page.getByTestId("dir-menu-notes").click();
      await page.getByTestId("menu-exclude-dir").click();
      await expect(appToast(page)).toBeVisible();
      await expect(notesDirNode).toHaveCount(0);
      await expect(page.getByTestId("excluded-dirs-header")).toContainText("已排除目录（2）");

      // 展开底部默认收起的「已排除目录」折叠区，点击 notes 的「取消排除」
      await page.getByTestId("excluded-dirs-header").click();
      const excludedPanel = page.getByTestId("excluded-dirs-panel");
      await expect(excludedPanel).toBeVisible();
      await expect(excludedPanel).toContainText("已自动排除概念与系统结构目录");
      await excludedPanel.getByTestId("restore-excluded-notes").click();
      await expect(appToast(page)).toBeVisible();

      // 恢复后 notes/tree-a.md 重回活跃树并保留柔和琥珀改动点（绝不吞漂移、去大红「改」徽标）
      const treeFileNode = page.locator(
        '[data-testid="doc-tree-file"][data-doc-path="notes/tree-a.md"]',
      );
      await expect(treeFileNode).toBeVisible();
      await expect(treeFileNode.getByTestId("doc-tree-drifted-dot")).toBeVisible();
      const statusAfterCycle = await getSystemStatusViaApi(stack.apiBaseUrl, stack.vault);
      expect(statusAfterCycle.counts.concepts).toBe(statusBeforeCycle.counts.concepts);
      expect(statusAfterCycle.counts.pending_concepts).toBe(
        statusBeforeCycle.counts.pending_concepts,
      );
    } finally {
      await stack.stop();
    }
  });

  test("10. 剧本 8③ 兜底重建与主题视觉：胶囊 [重建搜索索引] Popconfirm 成功 Toast、Rule 7 字级清零、原生 Typography、深色主题胶囊可读 (AC-R6-01 / ADR-043)", async ({
    page,
  }) => {
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({});
    try {
      writeNote(
        stack.vault.dir,
        "notes/rebuild-viz.md",
        "# 兜底重建视觉样本\n\n重建索引零丢失的观察文档。\n",
      );
      await expect
        .poll(
          async () => {
            const tree = await getDocumentsTreeViaApi(stack.apiBaseUrl, stack.vault);
            return tree.items.some((d) => d.relative_path === "notes/rebuild-viz.md");
          },
          { timeout: 4_000, intervals: [150] },
        )
        .toBe(true);
      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
      await navigateToView(page, "数据源");
      await page.mouse.move(720, 400);
      await expect(
        page.locator('[data-testid="doc-tree-file"][data-doc-path="notes/rebuild-viz.md"]'),
      ).toBeVisible();

      // ADR-054①：重建搜索索引兜底迁至设置页统一流水卡（Popconfirm 语义随迁不改）
      await openAuditPanel(page);
      const rebuildBtn = page.getByTestId("action-rebuild-index");
      await expect(rebuildBtn).toBeVisible();
      await rebuildBtn.click();
      const popconfirm = page.locator(".ant-popover").filter({
        hasText: "确认重建本地搜索索引？",
      });
      await expect(popconfirm).toBeVisible();
      await popconfirm.getByRole("button", { name: /重\s*建/ }).click();
      await expect(appToast(page)).toBeVisible();
      await page.keyboard.press("Escape");

      // Rule 7 字级与原生 Typography 断言回到文档库业务视图（设置页不承载该视觉量尺）
      await navigateToView(page, "数据源");
      const forbiddenClassCount = await page.evaluate(
        () => document.body.querySelectorAll(".t-12, .t-14, .t-18").length,
      );
      expect(forbiddenClassCount).toBe(0);
      await expect(page.locator("h3.ant-typography").first()).toBeVisible();

      await toggleUntilDark(page);
      const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
      expect(isDark).toBe(true);
      // ADR-054①：深色主题下统一流水卡与兜底动作可用（原顶栏胶囊已退役）
      await openAuditPanel(page);
      const darkAuditPanel = page.getByTestId("audit-logs-panel");
      await expect(darkAuditPanel).toBeVisible();
      await expect(page.getByTestId("action-calibrate")).toBeVisible();
      await expect(page.getByTestId("action-rebuild-index")).toBeVisible();
      await expect(page.getByTestId("audit-maintenance-card")).toBeVisible();
      await expect(darkAuditPanel).not.toContainText("实时监听已开启");
      await expectSyncIconRetired(page);
    } finally {
      await stack.stop();
    }
  });
});
