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

    // 剧本 27 自然引用 E2E 夹具
    writeTextFile(
      stack.vault.dir,
      "ops/checklist-ref.md",
      ["# 回滚检查单", "", "## 执行步骤", "", "第一步切流量。 ^step-1"].join("\n"),
    );
    writeTextFile(
      stack.vault.dir,
      "notes/scene-ref.md",
      [
        "# 现场记录",
        "",
        "第一次看 [[checklist-ref#执行步骤]]。",
        "第二次看 [[checklist-ref#^step-1]]。",
      ].join("\n"),
    );
    writeTextFile(
      stack.vault.dir,
      "notes/review-ref.md",
      ["# 复查记录", "", "核对 [检查单](../ops/checklist-ref.md) 后确认任务被重复投递。"].join(
        "\n",
      ),
    );

    // #132 游标分页与失效重查 E2E 夹具（25 条同词原段，覆盖 20/页 翻页）
    const paginationLines = ["# 分页批量记录", ""];
    for (let i = 1; i <= 25; i++) {
      paginationLines.push(`分页回归词 PGBATCH 第 ${String(i).padStart(2, "0")} 条记录。`, "");
    }
    writeTextFile(stack.vault.dir, "notes/pagination-batch.md", paginationLines.join("\n"));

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

    // 1. ADR-123: 默认落地页为「搜索」，切至「概念库」可见全部概念树
    await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
    await expect(page.getByTestId("search-workbench-view")).toBeVisible();
    await page.goto(`${stack.webBaseUrl}#/glossary`, { waitUntil: "networkidle" });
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

    // 3. Segmented 四态切换（含「文档」Tab 直达原文）+ 找教程开关
    const segmented = page.getByTestId("search-scope-segmented");
    await segmented.getByText("文档").click();
    await expect(page.getByTestId("search-documents-section")).toBeVisible();
    await expect(page.getByTestId("search-passages-section")).toHaveCount(0);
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
    await expect(page.getByText("未找到匹配的文档、概念或原段，可尝试更换关键词")).toBeVisible();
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

  test("#132 浏览器 E2E：游标分页加载更多无重复、索引变化后失效提示与一键重查", async ({
    page,
  }) => {
    if (!stack) throw new Error("Isolated stack not started");

    await page.goto(`${stack.webBaseUrl}/#/search?q=PGBATCH`, { waitUntil: "networkidle" });
    await expect(page.getByTestId("search-passages-section")).toBeVisible();
    const cards = page.locator('[data-testid^="search-passage-card-"]');
    await expect(cards).toHaveCount(20);
    await expect(page.getByTestId("search-load-more")).toBeVisible();

    // 正常翻页：20 -> 25，且无重复 passage_id
    await page.getByTestId("search-load-more").click();
    await expect(cards).toHaveCount(25);
    const ids = await cards.evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));
    expect(new Set(ids).size).toBe(25);

    // 重新加载第一页并修改文件+扫库令当前游标失效，点「加载更多」应弹出失效提示并可一键重查
    await page.reload({ waitUntil: "networkidle" });
    await expect(cards).toHaveCount(20);
    writeTextFile(
      stack.vault.dir,
      "notes/pagination-extra.md",
      "# 分页追加\n\n分页回归词 PGBATCH 索引更新触发游标失效。",
    );
    await scanLibraryViaApi(stack.apiBaseUrl);

    await page.getByTestId("search-load-more").click();
    await expect(page.getByTestId("search-cursor-invalidated-alert")).toBeVisible();
    await page.getByTestId("search-cursor-refresh-btn").click();
    await expect(page.getByTestId("search-cursor-invalidated-alert")).toHaveCount(0);
    await expect(cards).toHaveCount(20);
  });

  test("剧本 27 浏览器 E2E：正文自然链接开目标文档、检查器正反向引用计数与按行往返", async ({
    page,
  }) => {
    if (!stack) throw new Error("Isolated stack not started");

    const treeRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.DOCUMENTS_TREE}`);
    const treeJson = (await treeRes.json()) as {
      items: Array<{ id: string; relative_path: string }>;
    };
    const sceneDoc = treeJson.items.find((d) => d.relative_path === "notes/scene-ref.md");
    const checklistDoc = treeJson.items.find((d) => d.relative_path === "ops/checklist-ref.md");
    if (!sceneDoc || !checklistDoc) {
      throw new Error("Missing Script 27 fixture documents");
    }

    await page.goto(`${stack.webBaseUrl}/#/sources/${sceneDoc.id}`, {
      waitUntil: "networkidle",
    });
    // M41：引用收进检查器「引用」页签
    await page.getByRole("tab", { name: "引用" }).click();
    await expect(page.getByTestId("doc-references-outgoing")).toBeVisible();
    await expect(page.getByTestId("doc-references-outgoing")).toContainText("1 篇 2 处");

    // 点击正文自然链接直开《回滚检查单》
    await page.getByTestId("doc-link-inline").first().click();
    await expect(page).toHaveURL(new RegExp(`/sources/${checklistDoc.id}`));
    await page.getByRole("tab", { name: "引用" }).click();
    await expect(page.getByTestId("doc-references-incoming")).toBeVisible();
    await expect(page.getByTestId("doc-references-incoming")).toContainText("2 篇 3 处");

    // 从反向引用点《现场记录》第 4 行出处跳回来源行
    await page.getByTestId(`doc-ref-occ-incoming-${sceneDoc.id}-4`).click();
    await expect(page).toHaveURL(new RegExp(`/sources/${sceneDoc.id}`));
    await expect(page.locator('[data-line-no="4"][data-highlighted="true"]')).toBeVisible();

    // 验证《复查记录》中的本地相对 Markdown 链接在正文可直接点击打开《回滚检查单》
    const reviewDoc = treeJson.items.find((d) => d.relative_path === "notes/review-ref.md");
    if (!reviewDoc) throw new Error("Missing review-ref document");
    await page.goto(`${stack.webBaseUrl}/#/sources/${reviewDoc.id}`, {
      waitUntil: "networkidle",
    });
    await page.getByTestId("doc-link-inline").first().click();
    await expect(page).toHaveURL(new RegExp(`/sources/${checklistDoc.id}`));
  });

  test("#127 第 4 项浏览器 E2E：慢响应 A 晚于新查询 B 返回时不得覆盖 B 结果与状态", async ({
    page,
  }) => {
    if (!stack) throw new Error("Isolated stack not started");

    const releaseSlowA: Array<() => void> = [];
    let interceptedACount = 0;

    await page.route("**/api/{search,passages/search}*", async (route) => {
      const url = new URL(route.request().url());
      const q = url.searchParams.get("q") ?? "";
      if (q === "缓存雪崩") {
        interceptedACount += 1;
        await new Promise<void>((resolve) => {
          releaseSlowA.push(resolve);
        });
      }
      await route.continue();
    });

    await page.goto(`${stack.webBaseUrl}/#/search`, { waitUntil: "networkidle" });
    const input = page.getByTestId("search-workbench-input");

    // 1) 输入慢查询 A，等待请求进入拦截队列
    await input.fill("缓存雪崩");
    await expect.poll(() => interceptedACount).toBeGreaterThanOrEqual(1);

    // 2) 立刻改为快查询 B，验证 B 结果先稳定呈现
    await input.fill("撤回四月的碎片判断");
    const cards = page.locator('[data-testid^="search-passage-card-"]');
    await expect(cards.first()).toBeVisible();
    await expect(cards.first()).toContainText("2026-06-10");
    await expect(cards.first()).not.toContainText("升级后 Redis 内存升高");

    // 3) 放行迟到的 A 响应，验证页面仍保持 B 结果、无旧结果覆盖、无游标失效/报错
    for (const release of releaseSlowA) {
      release();
    }
    await page.waitForTimeout(300);
    await expect(cards.first()).toContainText("2026-06-10");
    await expect(cards.first()).not.toContainText("升级后 Redis 内存升高");
    await expect(page.getByTestId("search-cursor-invalidated-alert")).toHaveCount(0);
    await page.unroute("**/api/{search,passages/search}*");
  });
});
