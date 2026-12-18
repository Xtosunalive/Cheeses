import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import {
  type IsolatedFullStackHandle,
  expect,
  navigateToView,
  startIsolatedFullStack,
  test,
} from "./browser-helpers.js";
import { createConceptViaApi, getDocumentsTreeViaApi } from "./fixtures.js";

function writeNote(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

async function selectTermInLine(page: Page, lineNo: number, term: string): Promise<void> {
  await page.evaluate(
    ({ targetLine, targetTerm }) => {
      const lineEl = document.querySelector(
        `[data-testid="document-preview"] [data-line-no="${targetLine}"]`,
      );
      if (!lineEl) throw new Error(`Line ${targetLine} not found`);
      const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT);
      let matchedNode: Text | null = null;
      let startIdx = -1;
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        const idx = node.textContent?.indexOf(targetTerm) ?? -1;
        if (idx !== -1) {
          matchedNode = node;
          startIdx = idx;
          break;
        }
      }
      if (!matchedNode || startIdx === -1) {
        throw new Error(`Term "${targetTerm}" not found on line ${targetLine}`);
      }
      const range = document.createRange();
      range.setStart(matchedNode, startIdx);
      range.setEnd(matchedNode, startIdx + targetTerm.length);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      const previewEl = document.querySelector('[data-testid="document-preview"]');
      previewEl?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    },
    { targetLine: lineNo, targetTerm: term },
  );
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

/** rc-motion 进场类（缩放 / 淡入）：挂着期间浮层内容绕屏幕中心缩放。 */
const OPEN_MOTION_SELECTOR = ".ant-zoom-appear, .ant-zoom-enter, .ant-fade-appear, .ant-fade-enter";

/**
 * 等开窗动画彻底结束再驱动指针。antd 的缩放动画在浮层首帧按原尺寸绘制之后才挂上起始态（scale 0.2），
 * 所以「此刻没有动画类」不等于已静止，须自浮层可见起观察满一个动画周期。动画期间内容绕屏幕中心
 * 缩放，会让指针下方的卡片换人：悬停展开被清掉后，卡片回到静止指针下时按「卡片移到指针下」不再
 * 展开（E2E 实证的偶发失效）。
 */
async function waitForOpenMotionSettled(page: Page, visibleSince: number): Promise<void> {
  await expect
    .poll(
      async () =>
        Date.now() - visibleSince >= 500 &&
        (await page.locator(OPEN_MOTION_SELECTOR).count()) === 0,
      { timeout: 5_000 },
    )
    .toBe(true);
}

test.describe("cheeses v1.2 M6 浏览器级 E2E（剧本 9 / 剧本 14：按行号消歧同名概念 / 多候选浮条 / 概念库 3 分组视角 / 出处按文档聚合直跳行号）", () => {
  test("11. 剧本 9①+② 完整闭环：L5/L20 同名 token 软提醒落盘独立分色、L30 划词多候选浮条关联、⌘K 与下拉消歧、3 分组视角与出处聚合直跳行号", async ({
    page,
  }) => {
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      seedExcludedNoise: false,
    });
    const vaultDir = stack.vault.dir;

    try {
      const lines = Array.from({ length: 32 }, (_, idx) => `第 ${idx + 1} 行背景补充内容。`);
      lines[0] = "# Token 同形异义实战笔记";
      lines[4] = "大模型推理按照 token 词元切分文本并计算上下文费用。";
      lines[19] = "接口鉴权请求头携带 token 令牌校验访问者身份。";
      lines[27] = "第 28 行包含未绑定的 [[token]] 歧义双链。";
      lines[29] = "文末未绑定句提及 token 概念用于验证多候选浮条。";
      const tokenNoteRel = "notes/token-guide.md";
      const tokenNoteContent = `${lines.join("\n")}\n`;
      writeNote(vaultDir, tokenNoteRel, tokenNoteContent);
      writeNote(vaultDir, "root-overview.md", "# 根目录总览\n\n架构梳理文档。\n");

      const originalBytes = fs.readFileSync(path.join(vaultDir, tokenNoteRel));

      await expect
        .poll(
          async () => {
            const tree = await getDocumentsTreeViaApi(stack.apiBaseUrl, stack.vault);
            return tree.items.length;
          },
          { timeout: 5_000, intervals: [150] },
        )
        .toBe(2);

      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
      await navigateToView(page, "数据源");

      // 打开 notes/token-guide.md
      await page.locator(`[data-testid="doc-tree-file"][data-doc-path="${tokenNoteRel}"]`).click();
      const preview = page.getByTestId("document-preview");
      await expect(preview).toBeVisible();

      // 1) L5 划选 token → 新建「token（词元）」
      await selectTermInLine(page, 5, "token");
      await expect(page.getByTestId("selection-create-concept-btn")).toBeVisible();
      await page.getByTestId("selection-create-concept-btn").click();
      await expect(page.getByTestId("quick-create-concept-form")).toBeVisible();
      await expect(page.getByTestId("quick-create-name-input")).toHaveValue("token");
      await page
        .getByTestId("quick-create-summary-input")
        .fill("大模型分词与计费的最小文本单元（词元）");
      await page.getByTestId("quick-keypoint-input-0").fill("决定上下文长度上限与推理费用");
      await page.getByTestId("btn-submit-quick-create-concept").click();
      await expect(page.getByTestId("btn-edit-concept")).toBeVisible();
      await page.locator(".ant-drawer-close").click();
      await expect(page.getByTestId("doc-concept-drawer")).toHaveCount(0);

      // 2) L20 划选 token → 点「另建」→ 看到内联黄色软提醒 → 仍用原名 token 落盘（令牌）
      await selectTermInLine(page, 20, "token");
      await expect(page.getByTestId("selection-create-disambiguated-btn")).toBeVisible();
      await page.getByTestId("selection-create-disambiguated-btn").click();
      await expect(page.getByTestId("quick-create-concept-form")).toBeVisible();
      await expect(page.getByTestId("quick-create-name-input")).toHaveValue("token");
      await expect(page.getByTestId("duplicate-concept-warning")).toContainText("词元");
      await page
        .getByTestId("quick-create-summary-input")
        .fill("请求头中用于身份校验的安全凭证（令牌）");
      await page
        .getByTestId("quick-keypoint-input-0")
        .fill("通常置于 Authorization Bearer 请求头传递");
      await page.getByTestId("btn-submit-quick-create-concept").click();
      await expect(page.getByTestId("btn-edit-concept")).toBeVisible();
      await page.locator(".ant-drawer-close").click();
      await expect(page.getByTestId("doc-concept-drawer")).toHaveCount(0);

      // 3) 核对 L5 与 L20 各自独立分色与阅读卡（绝不串混）
      const l5Pill = preview
        .locator('[data-line-no="5"] [data-testid="wikilink-highlight"]')
        .first();
      const l20Pill = preview
        .locator('[data-line-no="20"] [data-testid="wikilink-highlight"]')
        .first();
      await expect(l5Pill).toBeVisible();
      await expect(l20Pill).toBeVisible();

      const l5Key = await l5Pill.getAttribute("data-concept-key");
      const l20Key = await l20Pill.getAttribute("data-concept-key");
      const l5Color = await l5Pill.getAttribute("data-color-index");
      const l20Color = await l20Pill.getAttribute("data-color-index");
      expect(l5Key).toBeTruthy();
      expect(l20Key).toBeTruthy();
      expect(l5Key).not.toBe(l20Key);
      expect(l5Color).not.toBe(l20Color);

      // M41 验收修订：概念 Tab 为纯导航清单（同名概念两行，无内嵌详情/消歧副行），
      // 清除高亮同时收起正文词旁浮卡
      await page.getByTestId("btn-clear-concept-highlight").click();
      await expect(page.getByTestId("mentioned-concept-disambiguation-summary")).toHaveCount(0);
      await expect(page.getByTestId("concept-hover-card")).toHaveCount(0);
      const conceptRows = page.getByTestId("mentioned-concept-row").filter({
        hasText: "token",
      });
      await expect(conceptRows).toHaveCount(2);

      // 点击 L5 高亮词 → 词旁浮卡显示词元简介；点击 L20 高亮词 → 浮卡显示令牌简介
      await l5Pill.click();
      await expect(page.getByTestId("concept-hover-card")).toContainText("词元");
      await l20Pill.click();
      await expect(page.getByTestId("concept-hover-card")).toContainText("令牌");

      // 点击 L28 未绑定 [[token]] 歧义双链 → 弹出多候选浮条且不冲突 [data-line-no="28"]（P1 回归）
      const ambiguousPill = preview.getByTestId("ambiguous-wikilink-highlight").first();
      await expect(ambiguousPill).toBeVisible();
      await expect(preview.locator('[data-line-no="28"]')).toHaveCount(1);
      await ambiguousPill.click();
      await expect(page.getByTestId("selection-multi-candidate-list")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("selection-multi-candidate-list")).toHaveCount(0);

      // 4) 划选 L30 未绑定 token → 弹出多候选浮条，展示词元 & 令牌两个候选，点令牌的「关联此句」
      await selectTermInLine(page, 30, "token");
      const candidateList = page.getByTestId("selection-multi-candidate-list");
      await expect(candidateList).toBeVisible();
      await expect(candidateList.getByTestId("selection-multi-candidate-item")).toHaveCount(2);
      await expect(candidateList).toContainText("词元");
      await expect(candidateList).toContainText("令牌");

      const authCandidateRow = candidateList
        .getByTestId("selection-multi-candidate-item")
        .filter({ hasText: "令牌" });
      await authCandidateRow.getByTestId("selection-candidate-link-btn").click();

      // L30 绑定成功后，原文 L30 立即亮起并与 L20 同色同概念；原 .md 逐字节不变
      const l30Pill = preview
        .locator('[data-line-no="30"] [data-testid="wikilink-highlight"]')
        .first();
      await expect(l30Pill).toBeVisible();
      expect(await l30Pill.getAttribute("data-concept-key")).toBe(l20Key);
      expect(
        Buffer.compare(fs.readFileSync(path.join(vaultDir, tokenNoteRel)), originalBytes),
      ).toBe(0);

      // 5) ⌘K 全局检索 token：两个同名概念均显示各自简介消歧
      await page.keyboard.press("ControlOrMeta+k");
      const searchModal = page.getByTestId("global-search-modal");
      await expect(searchModal).toBeVisible();
      await page.getByTestId("global-search-input").fill("token");
      const conceptHits = searchModal.locator(
        '[data-testid="global-search-item"][data-kind="concept"]',
      );
      await expect(conceptHits).toHaveCount(2);
      await expect(searchModal).toContainText("词元");
      await expect(searchModal).toContainText("令牌");
      await page.keyboard.press("Escape");
      await expect(searchModal).toHaveCount(0);

      // 6) 概念库分组视图（剧本 14，v1.2 弃平铺收 3 分组视角）：胶囊控制舱 + 组卡网格 + 就地展开 + 弹窗 + 组卡头 jump
      await navigateToView(page, "概念库");
      await page.getByTestId("btn-create-concept").click();
      await page.getByTestId("create-concept-name-input").fill("独立架构术语");
      await page.getByTestId("create-concept-summary-input").fill("无原始文档来源的手建术语");
      await page.getByTestId("create-keypoint-input-0").fill("用于验证独立概念分组无漏项");
      // 建概念时带上「架构」标签，供 6.3 胶囊标签筛选使用
      await page.getByTestId("create-tag-input").fill("架构");
      await page.getByTestId("btn-add-create-tag").click();
      await page.getByTestId("btn-submit-create-concept").click();
      await expect(page.getByTestId("certified-concept-detail")).toBeVisible();

      // 服务端播种 22 个已确认概念（缺省落默认知识域），使默认域组达 25 个 → 弹窗翻页可控
      for (let i = 1; i <= 22; i++) {
        await createConceptViaApi(stack.apiBaseUrl, {
          name: `分组填充概念${String(i).padStart(2, "0")}`,
          summary: `分组视角批量填充简介 ${i}。`,
          key_points: ["验证组卡计数药丸与弹窗分页"],
        });
      }
      await navigateToView(page, "概念库");

      // —— 6.1 默认知识域视角（group_by=domain 默认态、URL 省略参数）：组卡 = 组名 + 计数药丸 + ≤3 小卡
      const grid = page.getByTestId("concept-group-grid");
      await expect(grid).toBeVisible();
      await expect(grid).toHaveAttribute("data-group-by", "domain");
      await expect(grid.getByTestId("concept-group-card")).toHaveCount(1);
      const domainCard = grid
        .locator('[data-testid="concept-group-card"]')
        .filter({ hasText: "默认知识域" });
      await expect(domainCard.getByTestId("concept-group-count")).toHaveText("25");
      await expect(domainCard.getByTestId("concept-card")).toHaveCount(3);
      // 组内总量唯一由计数药丸承担：无「更多 N 个…」；旧分段控制器与旧卡指标条整链退役
      await expect(grid.getByText(/更多 \d+ 个/)).toHaveCount(0);
      await expect(page.getByTestId("concept-group-segmented")).toHaveCount(0);
      await expect(page.getByTestId("concept-card-metrics")).toHaveCount(0);
      // 默认知识域为注册域（非特殊组），服务端投影出 jump
      await expect(domainCard.getByTestId("concept-group-jump")).toBeVisible();

      // —— 6.2 胶囊搜索（q 入 URL）：命中简介含「令牌」的唯一概念，空组结构性剔除
      const searchInput = page.getByTestId("concept-search-input");
      await searchInput.fill("令牌");
      await expect(page).toHaveURL(/[?&]q=/);
      await expect(grid.getByTestId("concept-group-card")).toHaveCount(1);
      await expect(domainCard.getByTestId("concept-group-count")).toHaveText("1");
      const searchedCards = grid.getByTestId("concept-card");
      await expect(searchedCards).toHaveCount(1);
      await expect(searchedCards).toHaveAttribute("data-certification", "certified");
      await searchInput.fill("");
      await expect(domainCard.getByTestId("concept-group-count")).toHaveText("25");

      // —— 6.3 胶囊标签筛选（tag 入 URL）：仅剩带「架构」标签的独立架构术语
      await page.getByTestId("concept-tag-filter").click();
      await page.locator(".ant-select-item-option", { hasText: "架构" }).first().click();
      await expect(page).toHaveURL(/[?&]tag=/);
      await expect(domainCard.getByTestId("concept-group-count")).toHaveText("1");
      await expect(grid.getByTestId("concept-card")).toHaveAttribute(
        "data-concept-name",
        "独立架构术语",
      );
      await page.getByTestId("concept-tag-filter").click();
      await page.locator(".ant-select-item-option", { hasText: "全部标签" }).first().click();
      await expect(domainCard.getByTestId("concept-group-count")).toHaveText("25");

      // —— 6.4 小卡悬停就地展开（0fr→1fr 原地撑开）+ 键盘聚焦触发展开；无指标条、无状态文字
      const firstMini = domainCard.getByTestId("concept-card").first();
      await firstMini.hover();
      await expect(firstMini).toHaveAttribute("aria-expanded", "true");
      await expect(firstMini.getByTestId("concept-card-expansion")).not.toBeEmpty();
      await expect(firstMini.getByTestId("concept-card-metrics")).toHaveCount(0);
      await expect(firstMini).not.toContainText("已确认");
      const secondMini = domainCard.getByTestId("concept-card").nth(1);
      await secondMini.focus();
      await page.mouse.move(20, 860);
      await expect(firstMini).toHaveAttribute("aria-expanded", "false");
      await expect(secondMini).toHaveAttribute("aria-expanded", "true");
      await page.mouse.move(20, 860);

      // —— 6.5 切「按目录」视角（胶囊 Dropdown）：目录组产 jump，特殊组沉底且无 jump
      await page.getByTestId("concept-group-switcher").click();
      await page.getByRole("menuitem", { name: "按目录" }).click();
      await expect(grid).toHaveAttribute("data-group-by", "dir");
      const dirCards = grid.getByTestId("concept-group-card");
      await expect(dirCards).toHaveCount(2);
      await expect(dirCards.nth(0)).toContainText("notes/");
      await expect(dirCards.nth(0).getByTestId("concept-group-count")).toHaveText("2");
      await expect(dirCards.nth(0).getByTestId("concept-group-jump")).toBeVisible();
      // 特殊组「独立概念（无来源文档）」沉底（22 批量 + 独立架构术语），服务端不产 jump → 无按钮
      await expect(dirCards.nth(1)).toContainText("独立概念（无来源文档）");
      await expect(dirCards.nth(1).getByTestId("concept-group-count")).toHaveText("23");
      await expect(dirCards.nth(1).getByTestId("concept-group-jump")).toHaveCount(0);

      // —— 6.6 切「按文件」视角：文件组 jump 直达 #/sources/<doc_id>
      await page.getByTestId("concept-group-switcher").click();
      await page.getByRole("menuitem", { name: "按文件" }).click();
      await expect(grid).toHaveAttribute("data-group-by", "file");
      const fileCards = grid.getByTestId("concept-group-card");
      await expect(fileCards).toHaveCount(2);
      await expect(fileCards.nth(0)).toContainText(tokenNoteRel);
      await expect(fileCards.nth(0).getByTestId("concept-group-count")).toHaveText("2");
      await fileCards.nth(0).getByTestId("concept-group-jump").click();
      await expect(page).toHaveURL(/#\/sources\/[0-9a-f-]{36}$/);
      await expect(page.getByTestId("document-detail-view")).toBeVisible();

      // —— 6.7 目录组 jump 直达数据源目录深链 #/sources?dir=notes（目录树选中且树上溯）
      await navigateToView(page, "概念库");
      await page.getByTestId("concept-group-switcher").click();
      await page.getByRole("menuitem", { name: "按目录" }).click();
      await expect(grid).toHaveAttribute("data-group-by", "dir");
      await grid.getByTestId("concept-group-card").nth(0).getByTestId("concept-group-jump").click();
      await expect(page).toHaveURL(/#\/sources\?dir=notes$/);
      await expect(
        page.getByTestId("sources-view").or(page.getByTestId("documents-view")),
      ).toBeVisible();
      await expect(
        page.locator('[data-testid="doc-tree-dir"][data-selected="true"]'),
      ).toHaveAttribute("data-dir-path", "notes");

      // —— 6.8 知识域组 jump 直达 Glossary 域视图 #/glossary?domain=<domain_id>
      // v3.5 M32 起分组视角记入浏览器本地偏好（跨导航、跨刷新保持）——6.7 的「按目录」
      // 视角会延续，须显式切回知识域视角后再核验 domain jump
      await navigateToView(page, "概念库");
      await page.getByTestId("concept-group-switcher").click();
      await page.getByRole("menuitem", { name: "按知识域" }).click();
      await expect(grid).toHaveAttribute("data-group-by", "domain");
      await grid.getByTestId("concept-group-card").nth(0).getByTestId("concept-group-jump").click();
      await expect(page).toHaveURL(/#\/glossary\?domain=[0-9a-f-]{36}$/);
      await expect(page.getByTestId("glossary-domain-header")).toBeVisible();
      await navigateToView(page, "概念库");

      // —— 6.9 近全屏浏览弹窗：默认知识域组 25 个概念；页大小 = 列 × 行（行按弹窗可用高度自适应、至少 2 行、不设上限）
      await domainCard.getByText("默认知识域").click();
      // antd v6 把 data-testid 透传到零尺寸 .ant-modal-root（mask/wrap 均 fixed 定位），
      // 可见性断言须落在有实体尺寸的 .ant-modal 面板上
      const modal = page.locator('[data-testid="concept-group-modal"] .ant-modal');
      await expect(modal).toBeVisible();
      const modalVisibleAt = Date.now();
      await expect(modal).toContainText("默认知识域");
      await expect(modal.getByTestId("concept-group-modal-count")).toHaveText("25");
      // 弹窗内不加跳转入口（卡头单入口）；弹窗卡为 ConceptMiniCard modal 变体（与小卡动作一致）
      await expect(modal.getByTestId("concept-group-jump")).toHaveCount(0);
      const modalFooter = modal.getByTestId("concept-group-modal-footer");
      const modalCards = modal.getByTestId("concept-modal-card");
      // 1440×900 视口：弹窗体实测 1344×701（5 列 × 9 行 = 45/页），25 个概念单页放得下
      // → 脚部只显「共 25」、无翻页钮
      await expect(modalFooter).toHaveText("共 25");
      await expect(modalFooter.getByRole("button")).toHaveCount(0);
      await expect(modalCards).toHaveCount(25);
      // 弹窗卡与小卡同一就地展开口径（用户裁决 2026-12-05）：悬停展开简介 + 路径
      await waitForOpenMotionSettled(page, modalVisibleAt);
      await modalCards.first().hover();
      await expect(modalCards.first()).toHaveAttribute("aria-expanded", "true");
      await expect(modalCards.first().getByTestId("concept-card-expansion")).not.toBeEmpty();
      await page.mouse.move(20, 880);
      // 矮视口（实测高 490 → 弹窗体 327px → 4 行 = 20/页）：行数随可用高度自适应减少，
      // 25 个概念分成两页，脚部切为「上一页 / 第 x / y 页 / 下一页」
      await page.setViewportSize({ width: 1440, height: 490 });
      await expect(modalFooter).toContainText("第 1 / 2 页");
      await expect(modalFooter.getByRole("button", { name: "上一页" })).toBeDisabled();
      const modalFirstPageSize = await modalCards.count();
      expect(modalFirstPageSize).toBeGreaterThan(0);
      expect(modalFirstPageSize).toBeLessThan(25);
      await modalFooter.getByRole("button", { name: "下一页" }).click();
      await expect(modalFooter).toContainText("第 2 / 2 页");
      await expect(modalFooter.getByRole("button", { name: "下一页" })).toBeDisabled();
      await expect(modalFooter.getByRole("button", { name: "上一页" })).toBeEnabled();
      await expect(modalCards).toHaveCount(25 - modalFirstPageSize);
      // 视口回到 1440×900：页大小随可用高度回升，页码夹回有效范围 → 回到单页「共 25」
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(modalFooter).toHaveText("共 25");
      await expect(modalCards).toHaveCount(25);
      // 组内按名称排序，两张 token 卡固定在前列；按名称过滤（不依赖展开态文本——
      // 指针静止时 Chromium 会对重排后出现在指针下的卡补发 mouseenter，展开态随指针位置而定）
      const tokenModalCard = modalCards.filter({ hasText: "token" }).first();
      await expect(tokenModalCard).toBeVisible();
      await tokenModalCard.click();
      await expect(page.getByTestId("certified-concept-detail")).toBeVisible();

      // —— 7a) 返回态恢复（AC-R12-05）：从详情返回概念库，内存按原组原页重开弹窗（弹窗态不入 URL；
      // 注意须在旁路文档详情之前验证——文档详情同样会改写「返回上一页」的来源记忆）
      await page.getByTestId("btn-back-to-origin").click();
      await expect(page).toHaveURL(/#\/glossary$/);
      await expect(modal).toBeVisible();
      await expect(modal).toContainText("默认知识域");
      await expect(modalFooter).toHaveText("共 25");
      // 矮视口下翻到第 2 页再进详情：返回后须恢复到第 2 页（页码恢复须有可观测的区分度）
      await page.setViewportSize({ width: 1440, height: 490 });
      await expect(modalFooter).toContainText("第 1 / 2 页");
      await modalFooter.getByRole("button", { name: "下一页" }).click();
      await expect(modalFooter).toContainText("第 2 / 2 页");
      await expect(modalCards).toHaveCount(25 - modalFirstPageSize);
      await modalCards.first().click();
      await expect(page.getByTestId("certified-concept-detail")).toBeVisible();
      await page.getByTestId("btn-back-to-origin").click();
      await expect(page).toHaveURL(/#\/glossary$/);
      await expect(modal).toBeVisible();
      await expect(modalFooter).toContainText("第 2 / 2 页");
      await expect(modalCards).toHaveCount(25 - modalFirstPageSize);
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(modalFooter).toHaveText("共 25");
      await page.keyboard.press("Escape");
      await expect(modal).not.toBeVisible();

      // —— 7b) 返回态恢复（筛选入 URL）：dir 视角 + q=令牌 进详情再返回，视角与筛选完整还原
      await page.getByTestId("concept-group-switcher").click();
      await page.getByRole("menuitem", { name: "按目录" }).click();
      await expect(grid).toHaveAttribute("data-group-by", "dir");
      await searchInput.fill("令牌");
      await expect(page).toHaveURL(/group_by=dir/);
      const dirTokenCard = grid.getByTestId("concept-card");
      await expect(dirTokenCard).toHaveCount(1);
      await dirTokenCard.click();
      await expect(page.getByTestId("certified-concept-detail")).toBeVisible();
      await page.getByTestId("btn-back-to-origin").click();
      await expect(page).toHaveURL(/group_by=dir/);
      await expect(page).toHaveURL(/[?&]q=/);
      // status=all 为默认态序列化省略；status/tag/q 白名单仅存合法值
      await expect(page).not.toHaveURL(/status=/);
      await expect(grid).toHaveAttribute("data-group-by", "dir");
      await expect(searchInput).toHaveValue("令牌");
      await expect(grid.getByTestId("concept-card")).toHaveCount(1);

      // 7)（剧本 9 语义保留）「token（令牌）」概念详情页：按文档聚合出处（L20、L30 升序）与 L20 直跳行号
      await dirTokenCard.click();
      await expect(page.getByTestId("certified-concept-detail")).toBeVisible();
      await expect(page.getByTestId("evidence-document-group")).toHaveCount(1);
      await expect(page.getByTestId("evidence-document-group")).toContainText(tokenNoteRel);
      const evidenceRows = page.getByTestId("concept-evidence-item");
      await expect(evidenceRows).toHaveCount(2);
      await expect(evidenceRows.nth(0)).toHaveAttribute("data-locator", "L20");
      await expect(evidenceRows.nth(1)).toHaveAttribute("data-locator", "L30");

      // 点击 L20 摘录直跳文档阅读页对应行 + 展示「返回概念「token」」按钮
      await evidenceRows.nth(0).click();
      await expect(page.getByTestId("document-detail-view")).toBeVisible();
      await expect(page).toHaveURL(/line=20/);
      await expect(
        page.locator('[data-testid="document-preview"] [data-line-no="20"]'),
      ).toHaveAttribute("data-highlighted", "true");
      const backBtn = page.getByTestId("btn-back-to-source-concept");
      await expect(backBtn).toBeVisible();
      await expect(backBtn).toContainText("token");

      // 点击一键返回概念详情页（来源记忆指向文档详情，AC-R5-04 链路照旧）
      await backBtn.click();
      await expect(page.getByTestId("certified-concept-detail")).toBeVisible();

      // 8) 切深色主题检查无异常渲染
      await toggleUntilDark(page);
      await expect(page.getByTestId("evidence-document-group")).toBeVisible();
    } finally {
      await stack.stop();
    }
  });
});
