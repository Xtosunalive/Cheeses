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

/** 向隔离金库写入笔记（自动创建父目录，writeFileSync 不会建目录）。 */
function writeNote(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

/** 读取主导航条目上的数字徽标（无徽标或为 0 时返回 0）。 */
async function readNavBadgeCount(page: Page, navTestId: string): Promise<number> {
  const badge = page.locator(`[data-testid="${navTestId}"] .ant-badge-count`);
  const text = await badge.textContent().catch(() => null);
  const parsed = Number.parseInt(text ?? "", 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** 深色主题切换按钮按 system→light→dark 轮转，循环点击直至 html.dark 生效。 */
async function toggleUntilDark(page: Page): Promise<void> {
  for (let i = 0; i < 3; i++) {
    const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
    if (isDark) {
      return;
    }
    await page.getByTestId("action-toggle-theme").click();
  }
  await expect
    .poll(() => page.evaluate(() => document.documentElement.classList.contains("dark")), {
      timeout: 5_000,
    })
    .toBe(true);
}

test.describe("cheeses 0.2 M5 浏览器级 E2E（剧本 8：实时同步胶囊 / 目录树钻取与黑名单 / 兜底重建与主题视觉）", () => {
  test("8. 剧本 8① 实时同步与胶囊：写入笔记 ≤2s 自动入池（零手动按钮）、顶栏无扫描/重建/导入入口、胶囊可见 sync_logs 流水", async ({
    page,
  }) => {
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({});
    try {
      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
      await navigateToView(page, "文档库");

      // 顶栏撤手动扫描/重建按钮与旧 register 导入入口（不点任何扫描按钮）
      const topBar = page.getByTestId("app-top-bar");
      await expect(topBar.getByTestId("sync-capsule-trigger")).toBeVisible();
      await expect(page.getByTestId("action-scan-library")).toHaveCount(0);
      await expect(page.getByTestId("action-rebuild-index")).toHaveCount(0);
      await expect(page.getByRole("button", { name: /导入.*笔记/ })).toHaveCount(0);
      await expect(page.getByText(/导入.*笔记/)).toHaveCount(0);

      // 直接向金库 notes/ 写入新 .md（Node fs，模拟 Obsidian 保存）→ ≤2s 自动同步入池。
      // UI 无推送通道（react-query 关闭 focus 轮询），≤2s 契约在服务端入池上断言
      // （expect.poll timeout=2000 即 ≤2s 窗口），随后刷新页面即见（刷新不是扫描按钮）。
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
      // 汇总表「文档名」列渲染标题（首行 heading）而非文件名，行以 data-doc-path 定位
      await expect(
        page.locator('[data-testid="document-row"][data-doc-path="notes/live-sync.md"]'),
      ).toBeVisible();

      // 点开顶栏同步胶囊 → 可见 sync_logs 流水且含最新自动同步条目（watcher）
      await page.getByTestId("sync-capsule-trigger").click();
      const capsule = page.getByTestId("sync-capsule");
      await expect(capsule).toBeVisible();
      const logItems = capsule.getByTestId("sync-log-item");
      await expect(logItems.first()).toBeVisible();
      await expect(logItems.filter({ hasText: "自动同步" }).first()).toBeVisible();
      await page.keyboard.press("Escape");
    } finally {
      await stack.stop();
    }
  });

  test("9. 剧本 8② 树钻取 + 黑名单：DirectoryTree 与汇总表双向联动、目录 Dropdown 拉黑 archive/ 不入池不产 pending、拉黑期漂移移出后不吞 (AC-R5-06 / AC-R1-05)", async ({
    page,
  }) => {
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({});
    const vaultDir = stack.vault.dir;
    try {
      // 预置三层结构：notes/tree-a.md、notes/nested/tree-b.md、archive/old-note.md
      writeNote(vaultDir, "notes/tree-a.md", "# 树钻取甲\n\n双向联动样本 [[树钻取甲词]]。\n");
      writeNote(vaultDir, "notes/nested/tree-b.md", "# 树钻取乙\n\n嵌套目录对照样本。\n");
      writeNote(
        vaultDir,
        "archive/old-note.md",
        "# 归档旧笔记\n\n即将被拉黑的归档目录内容 [[归档旧词]]。\n",
      );
      // UI 首查在挂载时发出且无轮询：先等服务端 ≤2s 实时同步收敛，再打开页面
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
      // 行以 data-doc-path 定位（「文档名」列渲染标题而非文件名）
      const rowOf = (docPath: string) =>
        page.locator(`[data-testid="document-row"][data-doc-path="${docPath}"]`);
      await expect(rowOf("notes/tree-a.md")).toBeVisible();
      await expect(rowOf("notes/nested/tree-b.md")).toBeVisible();

      // 树选目录 → 表仅显示该目录直接下层文档 + 可清除的目录筛选条
      await page.locator('[data-testid="doc-tree-dir"][data-dir-path="notes"]').click();
      const dirTag = page.getByTestId("dir-filter-tag");
      await expect(dirTag).toBeVisible();
      await expect(dirTag).toContainText("notes");
      await expect(rowOf("notes/tree-a.md")).toBeVisible();
      await expect(rowOf("notes/nested/tree-b.md")).toHaveCount(0);
      await dirTag.locator(".anticon-close").click();
      await expect(dirTag).toHaveCount(0);

      // 表内目录列点击 → 反向选中树节点（出现 notes/nested 筛选条）
      await rowOf("notes/nested/tree-b.md").getByTestId("document-row-dir").click();
      await expect(page.getByTestId("dir-filter-tag")).toContainText("notes/nested");
      await expect(rowOf("notes/tree-a.md")).toHaveCount(0);
      await page.getByTestId("doc-tree-all").click();
      await expect(page.getByTestId("dir-filter-tag")).toHaveCount(0);

      // 目录 Dropdown 快捷操作：悬停 archive 目录 → … 菜单 → [加入黑名单]
      const archiveDirNode = page.locator('[data-testid="doc-tree-dir"][data-dir-path="archive"]');
      await archiveDirNode.hover();
      await page.getByTestId("dir-menu-archive").click();
      const addMenuItem = page.getByTestId("menu-add-blacklist");
      await expect(addMenuItem).toBeVisible();
      await addMenuItem.click();
      await expect(appToast(page)).toBeVisible();
      // 拉黑目录置灰：Typography delete 渲染为 <del>（删除线是 <del> 的 UA 样式，
      // 不在外层 span 上），以 <del> 存在性断言置灰标记；汇总表行同步标「已拉黑」
      await expect
        .poll(
          async () =>
            page.evaluate(
              () =>
                document.querySelector(
                  '[data-testid="doc-tree-dir"][data-dir-path="archive"] del',
                ) !== null,
            ),
          { timeout: 5_000 },
        )
        .toBe(true);
      await expect(
        page
          .locator('[data-testid="document-row"][data-doc-path="archive/old-note.md"]')
          .getByTestId("document-row-blacklist"),
      ).toBeVisible();

      // 拉黑目录放入含 [[新双链]] 笔记 → 不入池、pending 徽标不增。
      // 基线取 system status API（徽标滚动数字动画期 textContent 会拼接新旧数字，
      // 不可作基线）；UI 徽标只在刷新后的稳定挂载态读取比对。
      const pendingBefore = (await getSystemStatusViaApi(stack.apiBaseUrl, stack.vault)).counts
        .pending_concepts;
      writeNote(
        vaultDir,
        "archive/new-linked.md",
        "# 归档新笔记\n\n拉黑目录新双链 [[归档新词]] 不应入池。\n",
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
      await expect(
        page.locator('[data-testid="document-row"][data-doc-path="archive/new-linked.md"]'),
      ).toHaveCount(0);
      expect(await readNavBadgeCount(page, "nav-concepts")).toBe(pendingBefore);

      // 胶囊 → [目录黑名单…] 管理弹窗 → 列表含 archive/
      await page.getByTestId("sync-capsule-trigger").click();
      await page.getByTestId("action-open-blacklist").click();
      const modal = page.getByTestId("blacklist-modal");
      await expect(modal).toBeVisible();
      await expect(modal.getByTestId("blacklist-table")).toContainText("archive");

      // 拉黑期漂移不吞：Node fs 改文出 drifted 徽标 → 拉黑其目录 → 从弹窗移出 → 仍显 drifted
      fs.appendFileSync(
        path.join(vaultDir, "notes/tree-a.md"),
        "\n拉黑前改文：制造漂移徽标。\n",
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
      const statusBeforeCycle = await getSystemStatusViaApi(stack.apiBaseUrl, stack.vault);

      await expect(modal.getByTestId("blacklist-input")).toBeVisible();
      await modal.getByTestId("blacklist-input").fill("notes/");
      await modal.getByTestId("blacklist-add").click();
      await expect(modal.getByTestId("blacklist-table")).toContainText("notes");
      await page.reload({ waitUntil: "networkidle" });
      await expect(
        page
          .locator('[data-testid="document-row"][data-doc-path="notes/tree-a.md"]')
          .getByTestId("document-row-blacklist"),
      ).toBeVisible();

      // 从弹窗移出 notes/（当前 UI：行内移出按钮直接执行移出并自动重扫恢复）
      await page.getByTestId("sync-capsule-trigger").click();
      await page.getByTestId("action-open-blacklist").click();
      const modalAgain = page.getByTestId("blacklist-modal");
      await expect(modalAgain).toBeVisible();
      await modalAgain.getByTestId("blacklist-remove-notes").click();
      await expect(appToast(page)).toBeVisible();
      await expect
        .poll(
          async () => {
            const tree = await getDocumentsTreeViaApi(stack.apiBaseUrl, stack.vault);
            return tree.items.some((d) => d.relative_path === "notes/tree-a.md");
          },
          { timeout: 5_000, intervals: [150] },
        )
        .toBe(true);

      // 移出后该文档仍显 drifted 徽标（树节点「改」徽标 + 表状态列），绝不吞漂移
      await page.reload({ waitUntil: "networkidle" });
      await navigateToView(page, "文档库");
      const treeFileNode = page.locator(
        '[data-testid="doc-tree-file"][data-doc-path="notes/tree-a.md"]',
      );
      await expect(treeFileNode).toBeVisible();
      await expect(treeFileNode).toContainText("改");
      await expect(
        page
          .locator('[data-testid="document-row"][data-doc-path="notes/tree-a.md"]')
          .getByTestId("document-row-status"),
      ).toContainText(/改动|drifted|漂移/);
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
      // 先等服务端 ≤2s 实时同步收敛再打开页面（UI 无轮询通道）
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
      await expect(
        page.locator('[data-testid="document-row"][data-doc-path="notes/rebuild-viz.md"]'),
      ).toBeVisible();

      // 胶囊 → [重建搜索索引] Popconfirm → 确认 → 成功 Toast
      await page.getByTestId("sync-capsule-trigger").click();
      const rebuildBtn = page.getByTestId("action-rebuild-index");
      await expect(rebuildBtn).toBeVisible();
      await rebuildBtn.click();
      const popconfirm = page.locator(".ant-popover").filter({
        hasText: "确认重建本地搜索索引？",
      });
      await expect(popconfirm).toBeVisible();
      // AntD 双字按钮自动插空格（「重 建」），名称匹配须容忍空白
      await popconfirm.getByRole("button", { name: /重\s*建/ }).click();
      await expect(appToast(page)).toBeVisible();
      await page.keyboard.press("Escape");

      // Rule 7 视觉红线：.t-12/.t-14/.t-18 在 body 内彻底清零
      const forbiddenClassCount = await page.evaluate(
        () => document.body.querySelectorAll(".t-12, .t-14, .t-18").length,
      );
      expect(forbiddenClassCount).toBe(0);

      // 关键标题为 AntD 原生 Typography（ant-typography 类）
      await expect(page.locator("h4.ant-typography").first()).toBeVisible();

      // 切深色主题 → html.dark 生效且同步胶囊仍可读（可见 + 带状态文案）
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
