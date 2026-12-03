import fs from "node:fs";
import path from "node:path";
import {
  type IsolatedFullStackHandle,
  appToast,
  clickCapsuleCalibrate,
  expect,
  navigateToView,
  startIsolatedFullStack,
  summaryInput,
  test,
} from "./browser-helpers.js";
import {
  createConceptViaApi,
  fetchConceptDetailViaApi,
  fetchConceptWakeupViaApi,
  getDocumentsTreeViaApi,
  scanLibraryViaApi,
  seedPlainMentionNote,
} from "./fixtures.js";

test.describe("cheeses 0.2 M4 浏览器级 E2E（⌘K 搜索 / 反向唤醒 / 独立分框阅读编辑态）", () => {
  test("5. 剧本 7 ⌘K 全局悬浮搜索：自由属性值命中概念、键盘 ↓+Enter 直达详情、Esc 关闭与顶栏触发框唤起", async ({
    page,
  }) => {
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      seedExcludedNoise: false,
    });

    try {
      fs.mkdirSync(path.join(stack.vault.dir, "notes"), { recursive: true });
      fs.writeFileSync(
        path.join(stack.vault.dir, "notes/rfc-search-note.md"),
        ["# 规范检索笔记", "", "本文记录令牌鉴权规范的检索锚点。", ""].join("\n"),
        "utf8",
      );
      await scanLibraryViaApi(stack.apiBaseUrl);
      const created = await createConceptViaApi(stack.apiBaseUrl, {
        name: "JSON Web Token",
        aliases: ["JWT"],
        summary: "跨服务无状态鉴权的签名令牌机制。",
        key_points: ["由头部、载荷与签名三段组成"],
        properties: { 规范编号: "RFC 7519" },
      });
      const conceptId = created.concept.id;

      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });

      // Ctrl/Meta+K 唤起悬浮搜索
      await page.keyboard.press("ControlOrMeta+k");
      const modal = page.getByTestId("global-search-modal");
      const input = page.getByTestId("global-search-input");
      await expect(modal).toBeVisible();
      await expect(input).toBeVisible();

      // 输入自由属性值 → 结果命中该概念（role=option + data-kind="concept" + data-id）
      await input.fill("RFC 7519");
      const results = page.getByTestId("global-search-results");
      await expect(results).toBeVisible();
      const conceptOption = results.locator(
        `[role="option"][data-kind="concept"][data-id="${conceptId}"]`,
      );
      await expect(conceptOption).toHaveCount(1);
      await expect(conceptOption).toContainText("RFC 7519");

      // ↑↓ 选择 + Enter 直达概念详情（按 data-id 计算目标选项在候选中的位次）
      const optionIndex = await results
        .getByRole("option")
        .evaluateAll(
          (els, targetId) => els.findIndex((el) => el.getAttribute("data-id") === targetId),
          conceptId,
        );
      expect(optionIndex).toBeGreaterThanOrEqual(0);
      for (let i = 0; i <= optionIndex; i++) {
        await page.keyboard.press("ArrowDown");
      }
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(new RegExp(`#/concepts/${conceptId}$`));
      await expect(modal).toBeHidden();

      // Esc 关闭
      await page.keyboard.press("ControlOrMeta+k");
      await expect(modal).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(modal).toBeHidden();

      // 点顶栏触发框同样唤起
      await page.getByTestId("global-search-trigger").click();
      await expect(modal).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(modal).toBeHidden();
    } finally {
      await stack.stop();
    }
  });

  test("6. 剧本 7 FTS5 反向唤醒：只读建议排除已绑定与已双链文档、一键采纳写 evidence + Toast、复查不再建议且原文零改动", async ({
    page,
  }) => {
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      seedExcludedNoise: false,
    });

    try {
      fs.mkdirSync(path.join(stack.vault.dir, "notes"), { recursive: true });
      // A：双链文档（将作为初始证据绑定）；B：纯文本提及（唯一应被建议的历史文档）；C：仅双链文档
      const noteRelA = "notes/wakeup-bound.md";
      const noteRelC = "notes/wakeup-linked.md";
      fs.writeFileSync(
        path.join(stack.vault.dir, noteRelA),
        "# 唤醒绑定文档\n\n设计评审时确认 [[死信队列]] 的接入位置。\n",
        "utf8",
      );
      const noteRelB = seedPlainMentionNote(stack.vault.dir, "死信队列");
      fs.writeFileSync(
        path.join(stack.vault.dir, noteRelC),
        "# 唤醒双链文档\n\n另一篇笔记同样链接 [[死信队列]] 用于对照。\n",
        "utf8",
      );
      const originalBytes = new Map(
        [noteRelA, noteRelB, noteRelC].map((rel) => [
          rel,
          fs.readFileSync(path.join(stack.vault.dir, rel)),
        ]),
      );

      await scanLibraryViaApi(stack.apiBaseUrl);
      const docs = await getDocumentsTreeViaApi(stack.apiBaseUrl, stack.vault);
      const docA = docs.items.find((d) => d.relative_path === noteRelA);
      expect(docA).toBeTruthy();

      const created = await createConceptViaApi(stack.apiBaseUrl, {
        name: "死信队列",
        summary: "消费失败消息的隔离与重放通道。",
        key_points: ["达到重试上限后转入独立主题"],
        evidence: [
          {
            document_id: docA!.id,
            relative_path: noteRelA,
            content_hash: docA!.content_hash,
            locator: "L3",
            excerpt: "设计评审时确认 [[死信队列]] 的接入位置。",
          },
        ],
      });
      const conceptId = created.concept.id;

      // 同一 API 接缝预取建议：只应建议 B（A 已证据绑定、C 的 wikilink 已指向概念）
      const wakeBefore = await fetchConceptWakeupViaApi(stack.apiBaseUrl, conceptId);
      expect(wakeBefore.suggestions.map((s) => s.relative_path)).toEqual([noteRelB]);
      const suggestionB = wakeBefore.suggestions[0]!;

      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
      await navigateToView(page, "概念库");
      const certifiedTab = page
        .getByRole("tab", { name: /已确认/ })
        .or(page.getByRole("button", { name: /已确认/ }))
        .first();
      await expect(certifiedTab).toBeVisible();
      await certifiedTab.click();
      await page.getByText("死信队列").first().click();
      await expect(page.locator('[data-mode="read"]').first()).toBeVisible();

      // wakeup-panel 折叠面板出现 B；A / C 不出现
      const panel = page.getByTestId("wakeup-panel");
      await expect(panel).toBeVisible();
      const suggestionRow = panel.getByText(new RegExp(noteRelB)).first();
      if (!(await suggestionRow.isVisible())) {
        await panel.click(); // 展开折叠面板（若实现为默认折叠）
      }
      await expect(suggestionRow).toBeVisible();
      await expect(panel.getByText(new RegExp(noteRelA))).toHaveCount(0);
      await expect(panel.getByText(new RegExp(noteRelC))).toHaveCount(0);

      // 精确 testid：btn-adopt-evidence-<documentId>-L<n>
      const adoptBtn = page.getByTestId(
        `btn-adopt-evidence-${suggestionB.document_id}-${suggestionB.locator}`,
      );
      await expect(adoptBtn).toBeVisible();
      await adoptBtn.click();
      await expect(appToast(page)).toBeVisible();

      // 复查面板不再含 B；接口复核 evidence[] 新增 + 建议清空
      await expect(panel.getByText(new RegExp(noteRelB))).toHaveCount(0);
      const wakeAfter = await fetchConceptWakeupViaApi(stack.apiBaseUrl, conceptId);
      expect(wakeAfter.suggestions.map((s) => s.relative_path)).toEqual([]);
      const detailAfter = await fetchConceptDetailViaApi(stack.apiBaseUrl, conceptId);
      expect(
        detailAfter.evidence.some(
          (ev) => ev.relative_path === noteRelB && ev.locator === suggestionB.locator,
        ),
      ).toBe(true);

      // 全程原始 .md 字节零改动
      for (const [rel, bytes] of originalBytes.entries()) {
        expect(Buffer.compare(fs.readFileSync(path.join(stack.vault.dir, rel)), bytes)).toBe(0);
      }
    } finally {
      await stack.stop();
    }
  });

  test("7. 剧本 1/AC-R5-04 独立分框：阅读态默认、编辑态脏态保存、返回原页保留「已确认」筛选与文档来路", async ({
    page,
  }) => {
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: true,
      seedInitialConcept: true,
      seedExcludedNoise: false,
    });

    try {
      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
      await clickCapsuleCalibrate(page);

      // 概念库「已确认」进详情（来路 = 概念库 + 已确认页签）
      await navigateToView(page, "概念库");
      const certifiedTab = page
        .getByRole("tab", { name: /已确认/ })
        .or(page.getByRole("button", { name: /已确认/ }))
        .first();
      await expect(certifiedTab).toBeVisible();
      await certifiedTab.click();
      await page.getByText("Apache Kafka").first().click();

      const readMode = page.locator('[data-mode="read"]');
      const editMode = page.locator('[data-mode="edit"]');
      await expect(readMode.first()).toBeVisible();
      await expect(editMode).toHaveCount(0);
      await expect(page.getByTestId("btn-edit-concept")).toBeVisible();
      await expect(page.getByTestId("btn-save-concept")).toHaveCount(0);

      // 编辑态：无改动保存禁用 → 改简介（脏态）→ 保存 → Toast + 回只读态
      await page.getByTestId("btn-edit-concept").click();
      await expect(editMode.first()).toBeVisible();
      await expect(readMode).toHaveCount(0);
      await expect(page.getByTestId("btn-cancel-edit-concept")).toBeVisible();
      const saveBtn = page.getByTestId("btn-save-concept");
      await expect(saveBtn).toBeVisible();
      await expect(saveBtn).toBeDisabled();
      await summaryInput(page).fill("浏览器端验证脏态保存与回写的简介。");
      await expect(saveBtn).toBeEnabled();
      await saveBtn.click();
      await expect(appToast(page)).toBeVisible();
      await expect(readMode.first()).toBeVisible();
      await expect(editMode).toHaveCount(0);

      // ← 返回上一页：恢复概念库且「已确认」页签筛选态保留
      await page.getByTestId("btn-back-to-origin").click();
      await expect(page).toHaveURL(/#\/concepts\/?($|\?)/);
      const certifiedTabAfter = page
        .getByRole("tab", { name: /已确认/ })
        .or(page.getByRole("button", { name: /已确认/ }))
        .first();
      await expect(certifiedTabAfter).toBeVisible();
      await expect(page.getByRole("tab", { name: /已确认/ }).first()).toHaveAttribute(
        "aria-selected",
        "true",
      );

      // 再验「文档详情 → 概念 → 返回」：恢复文档来路页
      await navigateToView(page, "文档库");
      await page
        .getByText(/kafka\.md/)
        .first()
        .click();
      const preview = page.getByTestId("document-preview");
      await expect(preview).toBeVisible();
      const documentUrl = page.url();
      const kafkaPill = preview
        .locator('[data-testid="wikilink-highlight"]', { hasText: "[[Apache Kafka]]" })
        .first();
      await kafkaPill.click();
      const readingCard = page.getByTestId("doc-concept-reading-card");
      await expect(readingCard).toBeVisible();
      await readingCard.getByTestId("btn-reading-card-full-concept").click();
      await expect(readMode.first()).toBeVisible();
      await page.getByTestId("btn-back-to-origin").click();
      await expect(page).toHaveURL(documentUrl);
      await expect(preview).toBeVisible();
    } finally {
      await stack.stop();
    }
  });
});
