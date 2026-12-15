import fs from "node:fs";
import path from "node:path";
import { API_PATHS, DEFAULT_DOMAIN_ID } from "../../packages/shared/src/index.js";
import { expect, test } from "./browser-helpers.js";
import {
  type IsolatedFullStackHandle,
  scanLibraryViaApi,
  startIsolatedFullStack,
  writeTextFile,
} from "./fixtures.js";

/**
 * v3.6 M37 浏览器闭环回归（剧本 26–27 / EC-25~28）：
 * - 默认落地页保持概念库 + NavRail 第一主入口「搜索」+ ⌘K「全部」带入搜索工作台；
 * - 搜索工作台：Segmented、找教程开关、展开上下文、1 键标更正与 Popconfirm 撤销；
 * - 数据源「问题文件」汇总、文档失配横幅与人工重指认弹窗。
 */
test.describe("v3.6 M37 passages workbench and problem files (剧本 26-27 / EC-25~28)", () => {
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
      "notes/mismatch-src.md",
      [
        "# 失配测试文档",
        "",
        "这是一段用于验证失配重指认的原始段落，稍后将被大幅改写以触发待核验状态。",
        "",
        "本篇保留的第二段内容，用于人工重新指认目标。",
      ].join("\n"),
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

  test("剧本 26：默认落地概念库，⌘K 带入搜索页，支持切换、上下文展开、标更正与撤销", async ({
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

    await followupCandidates.locator('[data-testid^="followup-mark-corrects-"]').first().click();
    await expect(page.getByTestId(`passage-followups-${passageId}`)).toBeVisible();
    await expect(page.getByTestId(`passage-followups-${passageId}`)).toContainText("2026-06-10");
    await expect(
      followupCandidates.locator('[data-testid^="followup-confirmed-"]').first(),
    ).toBeVisible();

    const undoBtn = followupCandidates.locator('[data-testid^="followup-undo-"]').first();
    await undoBtn.click();
    await page.getByRole("button", { name: "确认撤销" }).click();
    await expect(page.getByTestId(`passage-followups-${passageId}`)).toHaveCount(0);
    await expect(
      followupCandidates.locator('[data-testid^="followup-mark-corrects-"]').first(),
    ).toBeVisible();

    // 5. 默认未点击不展开右栏；正文支持拖选复制且不误触选中；键盘选中展开 → 关闭/切范围收起；零结果不展开右栏；反向搜 6 月记录 → 4 月候选只提供「标为同事件」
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
    await expect(juneFollowups.locator('[data-testid^="followup-mark-corrects-"]')).toHaveCount(0);
    await expect(juneFollowups.locator('[data-testid^="followup-mark-followup-"]')).toHaveCount(0);
    await expect(juneFollowups.locator('[data-testid^="followup-mark-same_event-"]')).toHaveCount(
      1,
    );
  });

  test("剧本 27 & EC-25~28：数据源问题文件汇总、失配横幅与人工重指认闭环", async ({ page }) => {
    if (!stack) throw new Error("Isolated stack not started");

    const treeRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.DOCUMENTS_TREE}`);
    const treeJson = (await treeRes.json()) as {
      items: Array<{ id: string; relative_path: string }>;
    };
    const srcDoc = treeJson.items.find((d) => d.relative_path === "notes/mismatch-src.md");
    const tgtDoc = treeJson.items.find((d) => d.relative_path === "notes/cache-practice.md");
    if (!srcDoc || !tgtDoc) {
      throw new Error("Missing fixture documents");
    }

    const createLinkRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.PASSAGE_LINKS}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        relation_type: "followup",
        source: {
          document_id: srcDoc.id,
          relative_path: srcDoc.relative_path,
          block_id: null,
          selector: {
            exact: "这是一段用于验证失配重指认的原始段落，稍后将被大幅改写以触发待核验状态。",
            prefix: "",
            suffix: "",
          },
          last_start_line: 3,
          last_end_line: 3,
        },
        target: {
          document_id: tgtDoc.id,
          relative_path: tgtDoc.relative_path,
          block_id: null,
          selector: {
            exact: "后续补充：已在网关层加上局部降级开关。",
            prefix: "",
            suffix: "",
          },
          last_start_line: 8,
          last_end_line: 8,
        },
      }),
    });
    expect(createLinkRes.status).toBe(201);

    // 改写源文档并触发扫库，使关联进入 needs_review
    fs.writeFileSync(
      path.join(stack.vault.dir, "notes/mismatch-src.md"),
      [
        "# 失配测试文档",
        "",
        "完全重写的全新章节内容，与原摘录彻底无关。",
        "",
        "本篇保留的第二段内容，用于人工重新指认目标。",
      ].join("\n"),
      "utf8",
    );
    await scanLibraryViaApi(stack.apiBaseUrl);

    // 打开数据源 → 问题文件页签
    await page.goto(`${stack.webBaseUrl}/#/sources`, { waitUntil: "networkidle" });
    await page.getByTestId("sources-overview-segmented").getByText("问题文件").click();
    await expect(page.getByTestId("problem-files-view")).toBeVisible();
    await expect(page.getByTestId(`problem-file-row-${srcDoc.id}`)).toBeVisible();

    // 跳转文档详情 → 出现失配横幅 → 人工重指认
    await page.getByTestId(`problem-file-jump-${srcDoc.id}`).click();
    await expect(page.getByTestId("doc-mismatch-banner")).toBeVisible();
    await page.getByTestId("doc-mismatch-reassign-btn").click();
    await expect(page.getByTestId("mismatch-reassign-modal")).toBeVisible();
    const modal = page.getByTestId("mismatch-reassign-modal");
    await expect(modal.getByText("# 失配测试文档")).toHaveCount(0);
    await expect(modal.getByRole("button", { name: "确认定位" })).toBeDisabled();
    await modal.getByText("本篇保留的第二段内容，用于人工重新指认目标。").click();
    await modal.getByRole("button", { name: "确认定位" }).click();
    await expect(page.getByTestId("doc-mismatch-banner")).toHaveCount(0);

    // EC-25 & EC-27 & EC-28 端到端回归：游标分页、错库 409、禁止自指
    const p1Res = await fetch(`${stack.apiBaseUrl}${API_PATHS.PASSAGES_SEARCH}?q=缓存雪崩&limit=2`);
    expect(p1Res.status).toBe(200);
    const p1Json = (await p1Res.json()) as { next_cursor: string | null };
    expect(p1Json.next_cursor).toBeTruthy();

    const wrongLibRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.PASSAGE_LINKS}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-cheeses-library-id": "wrong-library-id",
      },
      body: JSON.stringify({
        relation_type: "corrects",
        source: {
          document_id: srcDoc.id,
          relative_path: srcDoc.relative_path,
          block_id: null,
          selector: { exact: "a", prefix: "", suffix: "" },
          last_start_line: 1,
          last_end_line: 1,
        },
        target: {
          document_id: tgtDoc.id,
          relative_path: tgtDoc.relative_path,
          block_id: null,
          selector: { exact: "b", prefix: "", suffix: "" },
          last_start_line: 1,
          last_end_line: 1,
        },
      }),
    });
    expect(wrongLibRes.status).toBe(409);

    const selfRefRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.PASSAGE_LINKS}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        relation_type: "corrects",
        source: {
          document_id: srcDoc.id,
          relative_path: srcDoc.relative_path,
          block_id: null,
          selector: { exact: "a", prefix: "", suffix: "" },
          last_start_line: 5,
          last_end_line: 5,
        },
        target: {
          document_id: srcDoc.id,
          relative_path: srcDoc.relative_path,
          block_id: null,
          selector: { exact: "a", prefix: "", suffix: "" },
          last_start_line: 5,
          last_end_line: 5,
        },
      }),
    });
    expect(selfRefRes.status).toBe(422);
  });
});
