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
import { getDocumentsTreeViaApi } from "./fixtures.js";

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

test.describe("cheeses 0.2 M6 浏览器级 E2E（剧本 9：按行号消歧同名概念 / 多候选浮条 / 概念库 4 维分组 / 出处按文档聚合直跳行号）", () => {
  test("11. 剧本 9①+② 完整闭环：L5/L20 同名 token 软提醒落盘独立分色、L30 划词多候选浮条关联、⌘K 与下拉消歧、4 维分组与出处聚合直跳行号", async ({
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
      await navigateToView(page, "文档库");

      // 打开 notes/token-guide.md
      await page.locator(`[data-testid="document-row"][data-doc-path="${tokenNoteRel}"]`).click();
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

      // 清除高亮收起阅读卡后，侧栏「本文概念」同名两行均展示简介消歧副行
      await page.getByTestId("btn-clear-concept-highlight").click();
      await expect(page.getByTestId("mentioned-concept-disambiguation-summary")).toHaveCount(2);

      // 点击 L5 高亮词 → 阅读卡显示词元简介；点击 L20 高亮词 → 阅读卡显示令牌简介
      await l5Pill.click();
      await expect(page.getByTestId("reading-card-summary")).toContainText("词元");
      await l20Pill.click();
      await expect(page.getByTestId("reading-card-summary")).toContainText("令牌");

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

      // 6) 概念库新建一个无来源独立概念，验证 4 维分组切换（平铺 / 知识域 / 目录 / 文件）
      await navigateToView(page, "概念库");
      await page.getByTestId("btn-create-concept").click();
      await page.getByTestId("create-concept-name-input").fill("独立架构术语");
      await page.getByTestId("create-concept-summary-input").fill("无原始文档来源的手建术语");
      await page.getByTestId("create-keypoint-input-0").fill("用于验证独立概念分组无漏项");
      await page.getByTestId("btn-submit-create-concept").click();
      await expect(page.getByTestId("certified-concept-detail")).toBeVisible();
      await navigateToView(page, "概念库");

      const segmented = page.getByTestId("concept-group-segmented");
      await expect(segmented).toBeVisible();

      // 按知识域分组
      await segmented.getByText("知识域").click();
      await expect(page.getByTestId("concept-groups-collapse")).toHaveAttribute(
        "data-group-by",
        "domain",
      );
      await expect(page.getByTestId("concept-group-header")).toContainText("默认知识域");

      // 按目录分组
      await segmented.getByText("目录").click();
      await expect(page.getByTestId("concept-groups-collapse")).toHaveAttribute(
        "data-group-by",
        "dir",
      );
      await expect(page.getByTestId("concept-groups-collapse")).toContainText("notes/");
      await expect(page.getByTestId("concept-groups-collapse")).toContainText(
        "独立概念（无来源文档）",
      );

      // 按文件分组
      await segmented.getByText("文件").click();
      await expect(page.getByTestId("concept-groups-collapse")).toHaveAttribute(
        "data-group-by",
        "file",
      );
      await expect(page.getByTestId("concept-groups-collapse")).toContainText(tokenNoteRel);
      await expect(page.getByTestId("concept-groups-collapse")).toContainText(
        "独立概念（无来源文档）",
      );

      // 7) 打开「token（令牌）」概念详情页 → 验证按文档聚合出处（L20、L30 升序）并点击 L20 直跳行号 + 返回原概念
      await page.getByTestId("concept-card").filter({ hasText: "令牌" }).first().click();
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

      // 点击一键返回概念详情页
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
