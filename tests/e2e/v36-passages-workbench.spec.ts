import { API_PATHS, DEFAULT_DOMAIN_ID } from "../../packages/shared/src/index.js";
import { expect, test } from "./browser-helpers.js";
import {
  type IsolatedFullStackHandle,
  scanLibraryViaApi,
  startIsolatedFullStack,
  writeTextFile,
} from "./fixtures.js";

/**
 * v3.6 浏览器闭环回归（剧本 26 / 问题文件与只读相关记录）：
 * - 默认落地页保持概念库 + NavRail 主入口「搜索」+ ⌘K「全部」带入搜索工作台；
 * - 搜索工作台：Segmented、找教程开关、展开上下文、共同线索相关记录（无人工标更正按钮）；
 * - 数据源「问题文件」汇总（PII 定位）与退场接口 404 / 错库 409。
 */
test.describe("v3.6 passages workbench and problem files", () => {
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
      "notes/cache-practice.md",
      [
        "---",
        "date: 2026-12-10",
        "---",
        "# 缓存雪崩排查记录",
        "",
        "线上出现缓存雪崩时，应给热点 Key 设置随机过期时间并启用互斥锁重建。",
        "",
        "后续补充：已在网关层加上局部降级开关。",
      ].join("\n"),
    );
    writeTextFile(
      stack.vault.dir,
      "notes/cache-tutorial.md",
      [
        "---",
        "date: 2026-12-01",
        "---",
        "# 缓存雪崩入门教程",
        "",
        "> 教程引用：什么是缓存雪崩？大量缓存在同一时刻失效导致数据库压力骤增。",
      ].join("\n"),
    );
    writeTextFile(
      stack.vault.dir,
      "notes/redis-old.md",
      [
        "---",
        "date: 2026-04-12",
        "project: 结算服务",
        "---",
        "# 结算服务 Redis 升级排查",
        "",
        "升级后 Redis 内存升高，初判是碎片问题，准备安排重启，编号 R72。",
      ].join("\n"),
    );
    writeTextFile(
      stack.vault.dir,
      "notes/redis-fix.md",
      [
        "---",
        "date: 2026-06-10",
        "project: 结算服务",
        "---",
        "# 结算服务 Redis 复查补记",
        "",
        "R72 复查：撤回四月的碎片判断，实际是过期时间漏配，补齐后恢复，无需重启。",
      ].join("\n"),
    );
    writeTextFile(
      stack.vault.dir,
      "notes/pii-sample.md",
      ["# 联系记录", "", "客服回访记录：联系邮箱 ops-alert@example.com 确认处理结果。"].join("\n"),
    );

    await scanLibraryViaApi(stack.apiBaseUrl);

    await fetch(`${stack.apiBaseUrl}${API_PATHS.CONCEPTS}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "缓存雪崩",
        aliases: ["Cache Avalanche"],
        summary: "大量缓存同时过期引发回源风暴。",
        key_points: ["随机过期时间", "互斥锁重建"],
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

  test("剧本 26：默认落地概念库，⌘K 带入搜索页，支持切换、上下文展开与共同线索相关记录", async ({
    page,
  }) => {
    if (!stack) throw new Error("Isolated stack not started");

    // 1. 默认落地页保持概念库不变
    await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
    await expect(page.getByTestId("glossary-tree-all")).toBeVisible();

    // 2. ⌘K 搜索弹窗输入「缓存雪崩」并点「全部」带入搜索工作台
    await page.keyboard.press("Meta+k").catch(() => undefined);
    if (
      !(await page
        .getByTestId("global-search-input")
        .isVisible()
        .catch(() => false))
    ) {
      await page.keyboard.press("Control+k");
    }
    await expect(page.getByTestId("global-search-input")).toBeVisible();
    await page.getByTestId("global-search-input").fill("缓存雪崩");
    await page.getByTestId("global-search-view-all").click();

    await expect(page.getByTestId("search-workbench-view")).toBeVisible();
    await expect(page.getByTestId("search-workbench-input")).toHaveValue("缓存雪崩");
    await expect(page.getByTestId("search-concepts-section")).toBeVisible();
    await expect(page.getByTestId("search-passages-section")).toBeVisible();

    // 3. Segmented 切换 + 找教程开关
    const segmented = page.getByTestId("search-scope-segmented");
    await segmented.getByText("原段").click();
    await expect(page.getByTestId("search-concepts-section")).toHaveCount(0);
    await expect(page.getByTestId("search-passages-section")).toBeVisible();
    await segmented.getByText("概念").click();
    await expect(page.getByTestId("search-passages-section")).toHaveCount(0);
    await expect(page.getByTestId("search-concepts-section")).toBeVisible();
    await segmented.getByText("全部").click();
    await expect(page.getByTestId("search-passages-section")).toBeVisible();

    await page.getByTestId("search-tutorial-switch").click();
    await expect(page.getByTestId("search-passages-section")).toBeVisible();
    await page.getByTestId("search-tutorial-switch").click();

    // 4. 展开上下文 + 锚点聚合后续原段（搜旧说法即可在原段卡展开 R72 复查补记并 1 键标更正与撤销）
    await page.getByTestId("search-workbench-input").fill("升级后 Redis 内存升高");
    const oldPassageCard = page.locator('[data-testid^="search-passage-card-"]').first();
    await expect(oldPassageCard).toBeVisible();
    await expect(page.locator('[data-testid^="search-passage-card-"]')).toHaveCount(1);
    const cardTestId = await oldPassageCard.getAttribute("data-testid");
    const passageId = (cardTestId ?? "").replace("search-passage-card-", "");

    await page.getByTestId(`passage-expand-context-${passageId}`).click();
    const toggleFollowupsBtn = page.getByTestId(`passage-toggle-followups-${passageId}`);
    await expect(toggleFollowupsBtn).toContainText("后续记录 1");
    await toggleFollowupsBtn.click();

    const followupCandidates = page.getByTestId(`passage-followups-candidates-${passageId}`);
    await expect(followupCandidates).toBeVisible();
    await expect(followupCandidates).toContainText("2026-06-10");
    await expect(followupCandidates).toContainText("r72");
    await expect(followupCandidates.locator('[data-testid^="followup-mark-"]')).toHaveCount(0);

    // 5. 默认未点击不展开右栏；正文支持拖选复制且不误触选中；键盘选中展开 → 关闭/切范围收起；零结果不展开右栏；反向搜 6 月记录 → 4 月候选只读展示
    await expect(page.getByTestId("side-panel")).toHaveCount(0);
    const oldPassageSelectBtn = page.getByTestId(`passage-select-${passageId}`);
    const box = await oldPassageSelectBtn.boundingBox();
    if (!box) throw new Error("Missing passage select button bounding box");
    await page.mouse.move(box.x + 8, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + Math.min(180, box.width - 8), box.y + box.height / 2, {
      steps: 6,
    });
    await page.mouse.up();
    const draggedText = await page.evaluate(() => window.getSelection()?.toString() ?? "");
    expect(draggedText.length).toBeGreaterThan(0);
    await expect(page.getByTestId("side-panel")).toHaveCount(0);
    await page.evaluate(() => window.getSelection()?.removeAllRanges());

    await oldPassageSelectBtn.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("passage-preview-panel")).toBeVisible();
    await expect(page.getByTestId("passage-preview-panel")).toContainText("2026-04-12");
    await expect(page.getByTestId("document-frontmatter-section")).toBeVisible();
    await expect(page.getByTestId("document-resolved-domains")).toBeVisible();
    await expect(page.getByTestId("passage-preview-mentioned-concepts")).toBeVisible();
    await expect(page.getByTestId("passage-preview-more-context")).toHaveCount(0);

    const scopeSeg = page.getByTestId("search-scope-segmented");
    await scopeSeg.getByText("概念").click();
    await expect(page.getByTestId("side-panel")).toHaveCount(0);
    await scopeSeg.getByText("全部").click();
    await expect(page.getByTestId("side-panel")).toHaveCount(0);

    await page.getByTestId("search-workbench-input").fill("zzzz不存在的词");
    await expect(page.getByText("未找到匹配的概念或原段，可尝试更换关键词")).toBeVisible();
    await expect(page.getByTestId("side-panel")).toHaveCount(0);

    await page.getByTestId("search-workbench-input").fill("撤回四月的碎片判断");
    const juneCard = page.locator('[data-testid^="search-passage-card-"]').first();
    await expect(juneCard).toBeVisible();
    await expect(juneCard).not.toContainText("升级后 Redis 内存升高");
    await expect(juneCard).toContainText("2026-06-10");
    const juneId = ((await juneCard.getAttribute("data-testid")) ?? "").replace(
      "search-passage-card-",
      "",
    );
    await page.getByTestId(`passage-toggle-followups-${juneId}`).click();
    const juneFollowups = page.getByTestId(`passage-followups-candidates-${juneId}`);
    await expect(juneFollowups).toBeVisible();
    await expect(juneFollowups).toContainText("2026-04-12");
    await expect(juneFollowups.locator('[data-testid^="followup-mark-"]')).toHaveCount(0);
  });

  test("数据源问题文件汇总（PII 定位）、游标分页、错库 409 与退场接口 404", async ({ page }) => {
    if (!stack) throw new Error("Isolated stack not started");

    const treeRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.DOCUMENTS_TREE}`);
    const treeJson = (await treeRes.json()) as {
      items: Array<{ id: string; relative_path: string }>;
    };
    const piiDoc = treeJson.items.find((d) => d.relative_path === "notes/pii-sample.md");
    if (!piiDoc) {
      throw new Error("Missing PII fixture document");
    }

    // 打开数据源 → 问题文件页签
    await page.goto(`${stack.webBaseUrl}/#/sources`, { waitUntil: "networkidle" });
    await page.getByTestId("sources-overview-segmented").getByText("问题文件").click();
    await expect(page.getByTestId("problem-files-view")).toBeVisible();
    await expect(page.getByTestId(`problem-file-row-${piiDoc.id}`)).toBeVisible();

    // 游标分页、错库 409、退场 /api/passage-links 404
    const p1Res = await fetch(`${stack.apiBaseUrl}${API_PATHS.PASSAGES_SEARCH}?q=缓存雪崩&limit=2`);
    expect(p1Res.status).toBe(200);
    const p1Json = (await p1Res.json()) as { next_cursor: string | null };
    expect(p1Json.next_cursor).toBeTruthy();

    const wrongLibRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.LIBRARY_SCAN}`, {
      method: "POST",
      headers: {
        "x-cheeses-library-id": "wrong-library-id",
      },
    });
    expect(wrongLibRes.status).toBe(409);

    const retiredRes = await fetch(`${stack.apiBaseUrl}/api/passage-links`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(retiredRes.status).toBe(404);
  });
});
