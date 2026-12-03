import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import {
  type IsolatedFullStackHandle,
  appToast,
  expect,
  navigateToView,
  startIsolatedFullStack,
  test,
} from "./browser-helpers.js";
import { getDocumentsTreeViaApi, getSystemStatusViaApi } from "./fixtures.js";

function writeNote(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

async function readNavBadgeCount(page: Page, navTestId: string): Promise<number> {
  const badge = page.locator(`[data-testid="${navTestId}"] .ant-badge-count`);
  const text = await badge.textContent().catch(() => null);
  const parsed = Number.parseInt(text ?? "", 10);
  return Number.isFinite(parsed) ? parsed : 0;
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

test.describe("cheeses 0.2 M5 浏览器级 E2E（剧本 8：实时同步胶囊 / 导航自动收放 / 目录树拖拽排除与已排除目录 / 主题视觉）", () => {
  test("8. 剧本 8① 实时同步与胶囊 + 导航自动收放：写入笔记 ≤2s 自动入池、顶栏无扫描/重建/导入与旧黑名单弹窗、导航栏悬停展开/离开收起", async ({
    page,
  }) => {
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({});
    try {
      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });

      // 左侧导航栏默认收起，鼠标悬停展开，移开自动收起（ADR-044）
      const sider = page.locator(".ant-layout-sider");
      await expect(sider).toHaveAttribute("data-collapsed", "true");
      await sider.hover();
      await expect(sider).toHaveAttribute("data-collapsed", "false");
      await page.mouse.move(720, 400);
      await expect(sider).toHaveAttribute("data-collapsed", "true");

      await navigateToView(page, "文档库");
      await page.mouse.move(720, 400);

      const topBar = page.getByTestId("app-top-bar");
      await expect(topBar.getByTestId("sync-capsule-trigger")).toBeVisible();
      await expect(page.getByTestId("action-scan-library")).toHaveCount(0);
      await expect(page.getByTestId("action-rebuild-index")).toHaveCount(0);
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
      await navigateToView(page, "文档库");
      await expect(
        page.locator('[data-testid="document-row"][data-doc-path="notes/live-sync.md"]'),
      ).toBeVisible();

      // 同步胶囊可见 sync_logs 流水，且不再包含旧黑名单弹窗按钮
      await page.getByTestId("sync-capsule-trigger").click();
      const capsule = page.getByTestId("sync-capsule");
      await expect(capsule).toBeVisible();
      await expect(capsule.getByTestId("action-open-blacklist")).toHaveCount(0);
      const logItems = capsule.getByTestId("sync-log-item");
      await expect(logItems.first()).toBeVisible();
      await expect(logItems.filter({ hasText: "自动同步" }).first()).toBeVisible();
      await page.keyboard.press("Escape");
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
      await navigateToView(page, "文档库");
      await page.mouse.move(720, 400);

      const rowOf = (docPath: string) =>
        page.locator(`[data-testid="document-row"][data-doc-path="${docPath}"]`);
      await expect(rowOf("notes/tree-a.md")).toBeVisible();
      await expect(rowOf("notes/nested/tree-b.md")).toBeVisible();
      await expect(rowOf("archive/old-note.md")).toBeVisible();

      // 树选目录 → 表仅显示该目录直接下层文档 + 可清除筛选条
      await page.locator('[data-testid="doc-tree-dir"][data-dir-path="notes"]').click();
      const dirTag = page.getByTestId("dir-filter-tag");
      await expect(dirTag).toBeVisible();
      await expect(dirTag).toContainText("notes");
      await expect(rowOf("notes/tree-a.md")).toBeVisible();
      await expect(rowOf("notes/nested/tree-b.md")).toHaveCount(0);
      await dirTag.locator(".anticon-close").click();
      await expect(dirTag).toHaveCount(0);

      // 表内目录列点击 → 反向选中树节点
      await rowOf("notes/nested/tree-b.md").getByTestId("document-row-dir").click();
      await expect(page.getByTestId("dir-filter-tag")).toContainText("notes/nested");
      await expect(rowOf("notes/tree-a.md")).toHaveCount(0);
      await page.getByTestId("doc-tree-all").click();
      await expect(page.getByTestId("dir-filter-tag")).toHaveCount(0);

      // 底部「已排除目录」默认收起
      await expect(page.getByTestId("excluded-dirs-panel")).toHaveCount(0);

      // 方式 1：将 archive 目录拖拽至底部「已排除目录」放置区 → 立即从上方文档树与汇总表移出！
      const archiveTreeNode = page
        .locator('[data-testid="doc-tree-dir"][data-dir-path="archive"]')
        .locator("xpath=ancestor::div[contains(@class,'ant-tree-treenode')]")
        .first();
      await archiveTreeNode.dragTo(page.getByTestId("excluded-dirs-dropzone"));
      await expect(appToast(page)).toBeVisible();
      await expect(
        page.locator('[data-testid="doc-tree-dir"][data-dir-path="archive"]'),
      ).toHaveCount(0);
      await expect(rowOf("archive/old-note.md")).toHaveCount(0);
      await expect(page.getByTestId("excluded-dirs-header")).toContainText("已排除目录（1）");

      // 已排除目录放入含 [[新双链]] 笔记 → 不入池、pending 徽标不增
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
      await navigateToView(page, "文档库");
      await page.mouse.move(720, 400);
      await expect(rowOf("archive/new-linked.md")).toHaveCount(0);
      expect(await readNavBadgeCount(page, "nav-concepts")).toBe(pendingBefore);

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

      // 恢复后 notes/tree-a.md 重回活跃树并保留 drifted 徽标（绝不吞漂移）
      const treeFileNode = page.locator(
        '[data-testid="doc-tree-file"][data-doc-path="notes/tree-a.md"]',
      );
      await expect(treeFileNode).toBeVisible();
      await expect(treeFileNode).toContainText("改");
      await expect(rowOf("notes/tree-a.md").getByTestId("document-row-status")).toContainText(
        /改动|drifted|漂移/,
      );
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
      await navigateToView(page, "文档库");
      await page.mouse.move(720, 400);
      await expect(
        page.locator('[data-testid="document-row"][data-doc-path="notes/rebuild-viz.md"]'),
      ).toBeVisible();

      await page.getByTestId("sync-capsule-trigger").click();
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

      const forbiddenClassCount = await page.evaluate(
        () => document.body.querySelectorAll(".t-12, .t-14, .t-18").length,
      );
      expect(forbiddenClassCount).toBe(0);
      await expect(page.locator("h4.ant-typography").first()).toBeVisible();

      await toggleUntilDark(page);
      const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
      expect(isDark).toBe(true);
      const capsuleTrigger = page.getByTestId("sync-capsule-trigger");
      await expect(capsuleTrigger).toBeVisible();
      await capsuleTrigger.click();
      await expect(page.getByTestId("sync-capsule")).toBeVisible();
      await expect(
        page
          .getByTestId("sync-capsule")
          .getByText(/实时监听已开启|实时监听已暂停/)
          .first(),
      ).toBeVisible();
    } finally {
      await stack.stop();
    }
  });
});
