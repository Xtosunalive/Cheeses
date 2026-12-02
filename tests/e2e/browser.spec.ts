import fs from "node:fs";
import path from "node:path";
import { type Locator, type Page, expect, test } from "@playwright/test";
import {
  INITIAL_KAFKA_NOTE_PATH,
  type IsolatedFullStackHandle,
  assertNoPathLeakage,
  seedExcludedNoiseFiles,
  seedInitialConcept,
  seedSampleNotes,
  startIsolatedFullStack,
} from "./fixtures.js";

function navContainer(page: Page): Locator {
  return page.getByRole("navigation", { name: "主导航" });
}

async function navigateToView(page: Page, viewName: "概念库" | "图谱" | "文档库"): Promise<void> {
  const nav = navContainer(page);
  await nav.hover();
  const candidate = nav.getByRole("button", { name: viewName }).first();
  await expect(candidate).toBeVisible();
  await candidate.click();
  await page.mouse.move(640, 120);
}

function summaryInput(page: Page): Locator {
  return page.getByLabel(/简介/).or(page.getByPlaceholder(/简介/)).first();
}

async function fillFirstKeyPoint(page: Page, value: string): Promise<void> {
  const pointField = page.getByLabel(/要点/).or(page.getByPlaceholder(/要点/)).first();

  if ((await pointField.count()) === 0) {
    const addPointBtn = page.getByRole("button", { name: /\+?\s*(添加)?要点/ }).first();
    await expect(addPointBtn).toBeVisible();
    await addPointBtn.click();
  }

  await expect(pointField).toBeVisible();
  await pointField.fill(value);
}

async function clickTopBarScan(page: Page): Promise<void> {
  const scanBtn = page.getByRole("button", { name: /扫描目录/ }).first();
  await expect(scanBtn).toBeVisible();
  await expect(scanBtn).toBeEnabled();
  await Promise.all([
    page.waitForResponse(
      (res) => res.url().includes("/api/library/scan") && res.request().method() === "POST",
    ),
    scanBtn.click(),
  ]);
}

test.describe("cheeses 0.1 浏览器级红队 E2E（隔离临时库 + 动态空闲端口）", () => {
  test("1. 空库双引导与 0.1 三视图外壳边界（无 0.2 偷跑入口）", async ({ page }) => {
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      seedExcludedNoise: false,
    });

    try {
      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });

      // Top bar global actions
      await expect(page.getByRole("button", { name: /扫描目录/ })).toBeVisible();
      await expect(page.getByRole("button", { name: /重建索引/ })).toBeVisible();

      // 0.1 NavRail has strictly 3 views: 概念库 / 图谱 / 文档库 (hover expands 48px rail to reveal labels)
      const nav = navContainer(page);
      await nav.hover();
      await expect(nav.getByRole("button", { name: "概念库" })).toBeVisible();
      await expect(nav.getByRole("button", { name: "图谱" })).toBeVisible();
      await expect(nav.getByRole("button", { name: "文档库" })).toBeVisible();
      await expect(nav.getByText("概念库")).toBeVisible();
      await expect(nav.getByText("图谱")).toBeVisible();
      await expect(nav.getByText("文档库")).toBeVisible();

      // 0.2 views MUST NOT appear in 0.1
      await expect(page.getByRole("button", { name: /筛选与规则/ })).toHaveCount(0);
      await expect(page.getByRole("link", { name: /筛选与规则/ })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^设置$/ })).toHaveCount(0);
      await expect(page.getByRole("link", { name: /^设置$/ })).toHaveCount(0);

      // Empty vault dual guidance (AC-R7-01 / docs/05 §2.0)
      const importAction = page
        .getByRole("button", { name: /导入.*笔记/ })
        .or(page.getByText(/导入.*笔记/))
        .first();
      const createAction = page
        .getByRole("button", { name: /新建概念/ })
        .or(page.getByText(/手动新建概念/))
        .first();
      await expect(importAction).toBeVisible();
      await expect(createAction).toBeVisible();

      // Zero host path leakage in rendered DOM
      const bodyText = await page.locator("body").innerText();
      assertNoPathLeakage(bodyText, stack.vault, "空库首页 DOM");
    } finally {
      await stack.stop();
    }
  });

  test("2. 黄金闭环：空库放笔记扫描 → 文档库高亮双链 → 概念库 pending/certified 按钮严格互斥 → 确认落盘/忽略 → 图谱浮卡直显简介与要点 → 改文源漂移与更新基线", async ({
    page,
  }) => {
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      seedExcludedNoise: false,
    });

    try {
      // Open empty vault first to verify real empty -> seeded transition
      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
      await expect(page.getByRole("button", { name: /导入.*笔记/ }).first()).toBeVisible();

      // Drop 3 pure MD notes + existing concept + excluded noise into isolated vault
      seedSampleNotes(stack.vault.dir);
      seedInitialConcept(stack.vault.dir);
      seedExcludedNoiseFiles(stack.vault.dir);

      // Step 1: Click top bar "扫描目录"
      await clickTopBarScan(page);

      // Step 2: Switch to "文档库" and verify 3 synced notes + wikilink preview
      await navigateToView(page, "文档库");
      await expect(page.getByText(/kafka\.md/).first()).toBeVisible();
      await expect(page.getByText(/redis\.md/).first()).toBeVisible();
      await expect(page.getByText(/draft\.md/).first()).toBeVisible();
      await expect(page.getByText("Apache-Kafka.md")).toHaveCount(0);

      // Open notes/kafka.md detail preview and verify per-concept color coding + alias color sharing + bidirectional click reading card (0.1.5)
      await page
        .getByText(/kafka\.md/)
        .first()
        .click();
      await expect(page.getByText(/已同步/).first()).toBeVisible();
      const docSidePanel = page.getByTestId("side-panel");
      await expect(docSidePanel.getByTestId("document-mentioned-concepts")).toBeVisible();
      await expect(docSidePanel.getByText("死信队列")).toBeVisible();
      await expect(docSidePanel.getByText("Apache Kafka")).toBeVisible();
      await expect(
        page.getByTestId("document-detail-view").getByTestId("document-mentioned-concepts"),
      ).toHaveCount(0);

      // 0.1.5 (1A): Distinct colors per concept, while alias [[Kafka]] shares the exact same color as [[Apache Kafka]]
      const preview = page.getByTestId("document-preview");
      const kafkaToken = preview
        .locator('[data-testid="wikilink-highlight"]', { hasText: "[[Apache Kafka]]" })
        .first();
      const kafkaAliasToken = preview
        .locator('[data-testid="wikilink-highlight"]', { hasText: "[[Kafka]]" })
        .first();
      const dlqToken = preview
        .locator('[data-testid="wikilink-highlight"]', { hasText: "[[死信队列]]" })
        .first();
      const kafkaColor = await kafkaToken.getAttribute("data-color-index");
      const kafkaAliasColor = await kafkaAliasToken.getAttribute("data-color-index");
      const dlqColor = await dlqToken.getAttribute("data-color-index");
      expect(kafkaColor).toBeTruthy();
      expect(kafkaAliasColor).toBe(kafkaColor);
      expect(dlqColor).not.toBe(kafkaColor);

      // 0.1.5 (2A + 3要): Clicking [[Kafka]] directly in the article highlights ALL Apache Kafka / Kafka tokens
      // AND expands Apache Kafka's inline Reading Card right in the sidebar!
      await kafkaAliasToken.click();
      await expect(kafkaToken).toHaveAttribute("data-active", "true");
      await expect(kafkaAliasToken).toHaveAttribute("data-active", "true");
      await expect(docSidePanel.getByTestId("doc-concept-reading-card")).toBeVisible();
      await expect(docSidePanel.getByTestId("reading-card-summary")).toContainText(
        "高吞吐分布式消息系统",
      );
      await expect(docSidePanel.getByTestId("btn-reading-card-graph")).toBeVisible();
      await docSidePanel.getByTestId("btn-clear-concept-highlight").click();

      // 0.1.8: Detached Floating Selection Toolbar -> verify zero overlap with selected text, test "关联已有" (link to Apache Kafka without editing source .md) AND "新建概念"
      const kafkaDiskBeforeQuickCreate = fs.readFileSync(
        path.join(stack.vault.dir, "notes/kafka.md"),
      );

      // Part A: Select "Broker" on Line 5 -> verify Floating Selection Toolbar sits cleanly to the SIDE (right/left, never above where desktop AI bars live!) -> open "关联已有" Select dropdown (must NOT flash-close!) -> link to "Apache Kafka"
      const brokerRect = await page.evaluate(() => {
        const lineEl = document.querySelector(
          '[data-testid="document-preview"] [data-line-no="5"]',
        );
        if (!lineEl) throw new Error("Line 5 not found in document preview");
        const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT);
        let textNode: Text | null = null;
        while (walker.nextNode()) {
          const cur = walker.currentNode as Text;
          if (cur.textContent?.includes("Broker")) {
            textNode = cur;
            break;
          }
        }
        if (!textNode || !textNode.textContent) {
          throw new Error("Target phrase Broker not found on line 5");
        }
        const start = textNode.textContent.indexOf("Broker");
        const range = document.createRange();
        range.setStart(textNode, start);
        range.setEnd(textNode, start + "Broker".length);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        const r = range.getBoundingClientRect();
        document
          .querySelector('[data-testid="document-preview"]')
          ?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      });

      const floatingToolbar = page.getByTestId("selection-floating-toolbar");
      await expect(floatingToolbar).toBeVisible();
      await expect(page.getByTestId("selection-copy-btn")).toBeVisible();
      await expect(page.getByTestId("selection-create-concept-btn")).toBeVisible();
      await expect(page.getByTestId("selection-link-existing-btn")).toBeVisible();

      // Verify side placement & zero occlusion: toolbar sits cleanly to the right OR left of selection (NOT above)
      const toolbarBox = await floatingToolbar.boundingBox();
      expect(toolbarBox).not.toBeNull();
      const placementAttr = await floatingToolbar.getAttribute("data-placement");
      expect(placementAttr === "right" || placementAttr === "left").toBe(true);
      const strictlyRight = toolbarBox!.x >= brokerRect.right + 4;
      const strictlyLeft = toolbarBox!.x + toolbarBox!.width <= brokerRect.left - 4;
      expect(strictlyRight || strictlyLeft).toBe(true);

      // Link "Broker" to existing "Apache Kafka": click "关联已有", interact with Select dropdown (verifying zero flash-close!), then confirm
      await page.getByTestId("selection-link-existing-btn").click();
      await expect(page.getByTestId("selection-link-panel")).toBeVisible();
      await page.getByTestId("selection-link-concept-select").click();
      await expect(page.getByTestId("selection-link-panel")).toBeVisible();
      await page.locator(".ant-select-item-option", { hasText: "Apache Kafka" }).first().click();
      await expect(page.getByTestId("selection-link-panel")).toBeVisible();
      await page.getByTestId("btn-confirm-link-existing").click();
      await expect(floatingToolbar).toHaveCount(0);
      await expect(
        preview.locator('[data-testid="wikilink-highlight"][data-match-source="evidence"]', {
          hasText: "Broker",
        }),
      ).toBeVisible();
      await docSidePanel.getByTestId("btn-clear-concept-highlight").click();

      // Part B: Select "顺序写压力" on Line 5 -> click "新建概念" in Floating Selection Toolbar -> non-blocking Drawer with auto-bound evidence & zero modification to source .md
      await page.evaluate(() => {
        const lineEl = document.querySelector(
          '[data-testid="document-preview"] [data-line-no="5"]',
        );
        if (!lineEl) throw new Error("Line 5 not found in document preview");
        const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT);
        let textNode: Text | null = null;
        while (walker.nextNode()) {
          const cur = walker.currentNode as Text;
          if (cur.textContent?.includes("顺序写压力")) {
            textNode = cur;
            break;
          }
        }
        if (!textNode || !textNode.textContent) {
          throw new Error("Target phrase 顺序写压力 not found on line 5");
        }
        const start = textNode.textContent.indexOf("顺序写压力");
        const range = document.createRange();
        range.setStart(textNode, start);
        range.setEnd(textNode, start + "顺序写压力".length);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        const previewEl = document.querySelector('[data-testid="document-preview"]');
        previewEl?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      });

      const selectionCreateBtn = page.getByTestId("selection-create-concept-btn");
      await expect(selectionCreateBtn).toBeVisible();
      await selectionCreateBtn.click();

      await expect(page.getByTestId("quick-create-concept-form")).toBeVisible();
      await expect(page.getByTestId("quick-create-name-input")).toHaveValue("顺序写压力");
      await page
        .getByTestId("quick-create-summary-input")
        .fill("磁盘顺序追加写入引发的 I/O 吞吐瓶颈。");
      await page
        .getByTestId("quick-keypoint-input-0")
        .fill("排查 Broker 吞吐下降时需与下游消费延迟区分定位");
      await page.getByTestId("btn-submit-quick-create-concept").click();

      // Drawer smoothly transitions to certified state (ready to link relations) while source .md stays byte-for-byte untouched!
      await expect(page.getByTestId("btn-save-concept")).toBeVisible();
      await expect(page.getByTestId("btn-open-create-relation")).toBeVisible();
      const kafkaDiskAfterQuickCreate = fs.readFileSync(
        path.join(stack.vault.dir, "notes/kafka.md"),
      );
      expect(Buffer.compare(kafkaDiskAfterQuickCreate, kafkaDiskBeforeQuickCreate)).toBe(0);

      // Evidence-linked concept immediately appears highlighted inside preview and in sidebar!
      await expect(
        preview.locator('[data-testid="wikilink-highlight"][data-match-source="evidence"]', {
          hasText: "顺序写压力",
        }),
      ).toBeVisible();
      await page.locator(".ant-drawer-close").click();
      await expect(page.getByTestId("doc-concept-drawer")).toHaveCount(0);
      await expect(docSidePanel.getByText("顺序写压力")).toBeVisible();
      await page.waitForTimeout(250); // let SinglePageView right-inset transition settle before reading boundingBox

      // Part C (0.1.11): Real mouse drag-selection directly across BOTH an evidence-highlighted pill ("顺序写压力")
      // and a wikilink-highlighted pill ("[[Apache Kafka]]") MUST select text, pop up toolbar with 查看 / 关联此句 / 另建,
      // and clicking "另建" opens QuickCreateConceptForm with disambiguation guidance!
      const highlightedPill = preview
        .locator('[data-testid="wikilink-highlight"][data-match-source="evidence"]', {
          hasText: "顺序写压力",
        })
        .first();
      const pillBox = await highlightedPill.boundingBox();
      expect(pillBox).not.toBeNull();
      await page.mouse.move(pillBox!.x + 3, pillBox!.y + pillBox!.height / 2);
      await page.mouse.down();
      await page.mouse.move(pillBox!.x + pillBox!.width - 3, pillBox!.y + pillBox!.height / 2, {
        steps: 8,
      });
      await page.mouse.up();

      await expect(floatingToolbar).toBeVisible();
      await expect(page.getByTestId("selection-inspect-existing-btn")).toContainText("顺序写压力");
      await expect(page.getByTestId("selection-quick-link-existing-btn")).toBeVisible();
      await expect(page.getByTestId("selection-create-disambiguated-btn")).toBeVisible();

      await page.getByTestId("selection-create-disambiguated-btn").click();
      await expect(page.getByTestId("quick-create-concept-form")).toBeVisible();
      await expect(page.getByTestId("quick-create-name-input")).toHaveValue("顺序写压力");
      await expect(page.getByTestId("quick-create-disambiguation-hint")).toContainText(
        "顺序写压力",
      );
      await page.locator(".ant-drawer-close").click();
      await expect(page.getByTestId("doc-concept-drawer")).toHaveCount(0);
      await page.waitForTimeout(250);

      // Also verify real mouse drag directly across a [[Apache Kafka]] wikilink pill!
      const kafkaPill = preview
        .locator('[data-testid="wikilink-highlight"][data-match-source="wikilink"]', {
          hasText: "[[Apache Kafka]]",
        })
        .first();
      const kafkaBox = await kafkaPill.boundingBox();
      expect(kafkaBox).not.toBeNull();
      await page.mouse.move(kafkaBox!.x + 3, kafkaBox!.y + kafkaBox!.height / 2);
      await page.mouse.down();
      await page.mouse.move(kafkaBox!.x + kafkaBox!.width - 3, kafkaBox!.y + kafkaBox!.height / 2, {
        steps: 8,
      });
      await page.mouse.up();
      await expect(floatingToolbar).toBeVisible();
      await expect(page.getByTestId("selection-inspect-existing-btn")).toContainText(
        "Apache Kafka",
      );
      await expect(page.getByTestId("selection-create-disambiguated-btn")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(floatingToolbar).toHaveCount(0);

      // Step 3 (0.1.4): Click "去确认" on "死信队列" in Document SidePanel -> opens non-blocking right Drawer
      // so the user can reference the highlighted source line on the left while confirming & polishing on the right!
      const dlqRow = docSidePanel.locator(
        '[data-testid="mentioned-concept-row"][data-concept-name="死信队列"]',
      );
      await dlqRow.getByTestId("btn-confirm-mentioned-concept").click();

      const conceptDrawer = page.getByTestId("doc-concept-drawer");
      await expect(conceptDrawer).toBeVisible();
      // Left original Markdown remains visible with the concept's source line highlighted
      await expect(page.getByTestId("document-preview")).toBeVisible();
      await expect(
        page.locator('[data-testid="document-preview"] [data-highlighted="true"]'),
      ).toContainText("[[死信队列]]");

      // Strict button mutual exclusion for pending state (State A) inside Drawer:
      // MUST show "确认并落盘" and "忽略", MUST HIDE "保存"
      const confirmBtn = page.getByTestId("btn-confirm-concept");
      const rejectBtn = page.getByTestId("btn-reject-concept");
      const saveBtn = page.getByTestId("btn-save-concept");

      await expect(confirmBtn).toBeVisible();
      await expect(rejectBtn).toBeVisible();
      await expect(saveBtn).toHaveCount(0);

      // Fill summary + key point while referencing left Markdown -> confirm & persist to concepts/
      const dlqSummary = "消费失败且超过重试上限后转入的隔离存储队列，避免阻塞主分区消费。";
      const dlqKeyPoint = "重试达上限后自动路由至独立死信主题便于排障与重放";

      await expect(summaryInput(page)).toBeVisible();
      await summaryInput(page).fill(dlqSummary);
      await fillFirstKeyPoint(page, dlqKeyPoint);
      await confirmBtn.click();

      // Drawer smoothly transitions to certified State B while staying on notes/kafka.md
      await expect(saveBtn).toBeVisible();
      await expect(confirmBtn).toHaveCount(0);
      await expect(rejectBtn).toHaveCount(0);
      await expect(page.getByRole("button", { name: /删除概念/ })).toHaveCount(0);
      // Confirming a concept MUST auto-dismiss the previous stale scan banner (0.1.1)
      await expect(page.getByTestId("cleanup-notice-banner")).toHaveCount(0);

      // Click "全屏打开概念页" in Drawer header -> opens full-page certified Concept Detail
      await page.getByTestId("btn-drawer-open-full-concept").click();
      await expect(page.getByTestId("certified-concept-detail")).toBeVisible();
      await expect(saveBtn).toBeVisible();
      await expect(confirmBtn).toHaveCount(0);
      await expect(rejectBtn).toHaveCount(0);

      // Re-scan to bring back scan summary banner, then edit & click 保存 -> stale scan banner MUST disappear!
      await clickTopBarScan(page);
      await expect(page.getByTestId("cleanup-notice-banner")).toContainText("扫描完成");
      await summaryInput(page).fill(`${dlqSummary}`);
      await saveBtn.click();
      await expect(page.getByTestId("save-success-indicator")).toBeVisible();
      await expect(page.getByTestId("cleanup-notice-banner")).toHaveCount(0);

      // Also verify Concepts Overview 4-column structured cards and full-page pending rejection of "测试噪音词"
      await navigateToView(page, "概念库");
      await expect(page.getByText("核心要点").first()).toBeVisible();
      await expect(page.getByText("自由属性").first()).toBeVisible();
      await expect(page.getByText("关联关系").first()).toBeVisible();
      await expect(page.getByText("来源出处").first()).toBeVisible();
      const pendingTab = page
        .getByRole("tab", { name: /待确认/ })
        .or(page.getByRole("button", { name: /待确认/ }))
        .first();
      await expect(pendingTab).toBeVisible();
      await pendingTab.click();
      await expect(page.getByText("假代码块双链")).toHaveCount(0);
      await expect(page.getByText("测试噪音词").first()).toBeVisible();
      await page.getByText("测试噪音词").first().click();
      await expect(page.getByTestId("btn-confirm-concept")).toBeVisible();
      await expect(page.getByTestId("btn-reject-concept")).toBeVisible();
      await expect(page.getByTestId("btn-save-concept")).toHaveCount(0);
      await page.getByTestId("btn-reject-concept").click();
      await expect(page.getByText("测试噪音词")).toHaveCount(0);

      // Step 4: Switch to "图谱" -> defaults to full-graph overview showing ALL certified concepts (0.1.2)
      await navigateToView(page, "图谱");
      const centerSelect = page.getByTestId("graph-center-select");
      await expect(centerSelect).toBeVisible();
      await expect(centerSelect).toHaveAttribute("data-selected-value", "");
      await expect(centerSelect).toContainText("全部概念（全局）");
      await expect(page.getByTestId("graph-svg")).toHaveAttribute("data-graph-mode", "full");

      const dlqGraphNode = page.locator('[data-testid="graph-node"][data-node-name="死信队列"]');
      const kafkaGraphNode = page.locator(
        '[data-testid="graph-node"][data-node-name="Apache Kafka"]',
      );
      await expect(dlqGraphNode).toBeVisible();
      await expect(kafkaGraphNode).toBeVisible();

      // Clicking 死信队列 in full graph highlights & opens card WITHOUT leaving full graph
      await dlqGraphNode.click();
      await expect(centerSelect).toHaveAttribute("data-selected-value", "");
      await expect(page.getByText(dlqSummary)).toBeVisible();
      await expect(page.getByText(dlqKeyPoint)).toBeVisible();
      await expect(page.getByTestId("expansion-open-source-doc")).toContainText("notes/kafka.md");
      await expect(page.getByTestId("graph-focus-node")).toBeVisible();

      // Click Apache Kafka in full graph -> inspect properties -> click "聚焦 1 跳" to enter center mode
      await kafkaGraphNode.click();
      const expansionCard = page.getByTestId("graph-expansion-card");
      await expect(expansionCard.getByTestId("expansion-node-properties")).toBeVisible();
      await expect(expansionCard).toContainText("通信协议");
      await expect(expansionCard).toContainText("TCP");
      await expansionCard.getByTestId("graph-focus-node").click();

      await expect(page.getByTestId("graph-svg")).toHaveAttribute("data-graph-mode", "center");
      await expect(page.getByTestId("graph-focus-hint")).toContainText("点击空白处返回全图");
      await expect(page.getByTestId("graph-focus-node")).toHaveCount(0);

      // Clicking empty canvas background directly exits 1-hop focus back to full graph overview (0.1.2)
      await page.getByTestId("graph-canvas-bg").click({ position: { x: 24, y: 540 } });
      await expect(page.getByTestId("graph-svg")).toHaveAttribute("data-graph-mode", "full");
      await expect(centerSelect).toHaveAttribute("data-selected-value", "");
      await expect(page.getByTestId("graph-expansion-card")).toHaveCount(0);

      // Step 5: Modify notes/kafka.md on disk -> click "扫描目录" -> verify drift -> "已核对，更新基线" -> rescan clean
      const kafkaAbsPath = path.join(stack.vault.dir, "notes/kafka.md");
      fs.appendFileSync(kafkaAbsPath, "\n浏览器 E2E 源漂移验证追加段落。\n", "utf8");
      await clickTopBarScan(page);

      await navigateToView(page, "文档库");
      const driftedFilter = page
        .getByLabel(/仅看有改动/)
        .or(page.getByRole("checkbox", { name: /仅看有改动/ }))
        .or(page.getByText(/仅看有改动/))
        .first();
      await expect(driftedFilter).toBeVisible();
      await driftedFilter.click();

      await expect(page.getByText(/原文有改动/).first()).toBeVisible();
      await expect(page.getByText(/kafka\.md/).first()).toBeVisible();
      await page
        .getByText(/kafka\.md/)
        .first()
        .click();

      const ackBtn = page.getByRole("button", { name: /已核对，更新基线/ });
      await expect(ackBtn).toBeVisible();
      await ackBtn.click();

      await expect(page.getByText(/已同步/).first()).toBeVisible();

      // Re-scan should NOT re-flag kafka.md as drifted
      await clickTopBarScan(page);
      await expect(page.getByRole("button", { name: /已核对，更新基线/ })).toHaveCount(0);

      // Step 6: Move unchanged notes/redis.md into subfolder -> scan preserves rejected 测试噪音词 (no re-confirmation)
      const redisOldAbs = path.join(stack.vault.dir, "notes/redis.md");
      const redisNewAbs = path.join(stack.vault.dir, "软件工程管理/redis.md");
      fs.mkdirSync(path.dirname(redisNewAbs), { recursive: true });
      fs.renameSync(redisOldAbs, redisNewAbs);
      await clickTopBarScan(page);
      await expect(page.getByTestId("cleanup-notice-banner")).toContainText(
        "已同步更新 1 篇移动的普通文档路径",
      );
      await navigateToView(page, "概念库");
      await pendingTab.click();
      await expect(page.getByText("测试噪音词")).toHaveCount(0);

      // Step 7: Delete concept page in Obsidian -> top banner explicitly reports 概念文档 (not 普通文档)
      fs.unlinkSync(path.join(stack.vault.dir, "concepts/死信队列.md"));
      await clickTopBarScan(page);
      const conceptDelBanner = page.getByTestId("cleanup-notice-banner");
      await expect(conceptDelBanner).toContainText("已同步移除 1 份概念文档");
      await expect(conceptDelBanner).not.toContainText("普通文档");

      // Red-team UI visual/copy hygiene audit (docs/05 §7.2):
      // Zero path leakage, zero forbidden internal jargon, zero middle-dot separator
      const visibleText = await page.locator("body").innerText();
      assertNoPathLeakage(visibleText, stack.vault, "工作台主界面 DOM");
      expect(visibleText).not.toContain("decisions.yaml");
      expect(visibleText).not.toContain("ReadModel");
      expect(visibleText).not.toContain("VAL-05");
      expect(visibleText).not.toContain("·");
    } finally {
      await stack.stop();
    }
  });

  test("3. 剧本 5 浏览器核验：损坏 YAML 格式异常隔离定位与并发手改 409 硬拦截弹窗", async ({
    page,
  }) => {
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: true,
      seedInitialConcept: true,
      seedExcludedNoise: false,
    });

    try {
      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
      await clickTopBarScan(page);

      // Part A: Inject duplicate YAML key in concepts/Apache-Kafka.md -> scan -> check "格式异常"
      const kafkaConceptAbs = path.join(stack.vault.dir, INITIAL_KAFKA_NOTE_PATH);
      const validBackup = fs.readFileSync(kafkaConceptAbs, "utf8");
      const lines = validBackup.split("\n");
      const summaryIdx = lines.findIndex((l) => l.startsWith("summary:"));
      const injectedLine = summaryIdx + 2;
      const corrupted = [
        ...lines.slice(0, summaryIdx + 1),
        'summary: "浏览器 E2E 故意注入的重复键"',
        ...lines.slice(summaryIdx + 1),
      ].join("\n");
      fs.writeFileSync(kafkaConceptAbs, corrupted, "utf8");

      await clickTopBarScan(page);
      await navigateToView(page, "概念库");
      const invalidTab = page
        .getByRole("tab", { name: /格式异常/ })
        .or(page.getByRole("button", { name: /格式异常/ }))
        .first();
      await expect(invalidTab).toBeVisible();
      await invalidTab.click();

      await expect(page.getByText(/Apache-Kafka\.md/).first()).toBeVisible();
      await expect(page.getByText(new RegExp(String(injectedLine))).first()).toBeVisible();

      // Restore valid concept page & re-scan
      fs.writeFileSync(kafkaConceptAbs, validBackup, "utf8");
      await clickTopBarScan(page);

      // Part B: Open certified Apache Kafka, edit on disk concurrently, click "保存" -> 409 dialog & zero overwrite
      const certifiedTab = page
        .getByRole("tab", { name: /已确认/ })
        .or(page.getByRole("button", { name: /已确认/ }))
        .first();
      await certifiedTab.click();
      await page.getByText("Apache Kafka").first().click();
      await expect(page.getByRole("button", { name: /^保存$/ })).toBeVisible();

      const manualLine = "\nObsidian 并发手改保护标记：BROWSER_409_KEEP_ME\n";
      fs.appendFileSync(kafkaConceptAbs, manualLine, "utf8");
      const diskBytesBeforeSave = fs.readFileSync(kafkaConceptAbs);

      await summaryInput(page).fill("浏览器端未察觉磁盘并发修改而提交的简介。");
      await page.getByRole("button", { name: /^保存$/ }).click();

      // Must present 409 conflict interception modal/prompt with reload option
      const reloadDiskAction = page
        .getByRole("button", { name: /重新加载磁盘最新/ })
        .or(page.getByText(/重新加载磁盘最新/))
        .first();
      await expect(reloadDiskAction).toBeVisible();

      // Verify zero bytes of manual edit on disk were overwritten
      const diskBytesAfterSave = fs.readFileSync(kafkaConceptAbs);
      expect(Buffer.compare(diskBytesAfterSave, diskBytesBeforeSave)).toBe(0);
    } finally {
      await stack.stop();
    }
  });

  test("4. 剧本 6 浏览器核验：原文标签复用、同文 8 色分色与轻阅读卡、划词侧边浮条新建/关联/另建与原文零改动", async ({
    page,
  }) => {
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: true,
      seedExcludedNoise: false,
    });

    try {
      const noteRel = "notes/scenario6-reading.md";
      const noteAbs = path.join(stack.vault.dir, noteRel);
      fs.mkdirSync(path.dirname(noteAbs), { recursive: true });
      fs.writeFileSync(
        noteAbs,
        [
          "---",
          "title: 剧本六阅读与划词笔记",
          "tags:",
          "  - 架构实践",
          "  - 中间件",
          "---",
          "# 剧本六阅读与划词笔记",
          "",
          "核心链路依赖 [[Apache Kafka]] 与别名 [[Kafka]]，同时配合 [[死信队列]] 兜底 #高吞吐 场景。",
          "",
          "```ts",
          "// #代码块假标签 与 [[假双链]] 必须忽略",
          "```",
          "",
          "性能排查聚焦 主分区瓶颈 与 顺序写优化 两个维度。",
        ].join("\n"),
        "utf8",
      );
      const originalBytes = fs.readFileSync(noteAbs);

      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
      await clickTopBarScan(page);
      await navigateToView(page, "文档库");
      await page.getByText("scenario6-reading.md").first().click();

      const preview = page.getByTestId("document-preview");
      const sidePanel = page.getByTestId("side-panel");
      await expect(preview).toBeVisible();

      // 1. AC-R1-03: Source tags rendered cleanly in SidePanel (YAML + inline #tag, skipping code block)
      const sourceTagsBox = sidePanel.getByTestId("document-source-tags");
      await expect(sourceTagsBox).toBeVisible();
      await expect(sourceTagsBox).toContainText("#架构实践");
      await expect(sourceTagsBox).toContainText("#中间件");
      await expect(sourceTagsBox).toContainText("#高吞吐");
      await expect(sourceTagsBox).not.toContainText("代码块假标签");

      // 2. AC-R5-02: Per-concept color coding (alias shares exact color) + inline reading card
      const kafkaFull = preview
        .locator('[data-testid="wikilink-highlight"]', { hasText: "[[Apache Kafka]]" })
        .first();
      const kafkaAlias = preview
        .locator('[data-testid="wikilink-highlight"]', { hasText: "[[Kafka]]" })
        .first();
      const dlqToken = preview
        .locator('[data-testid="wikilink-highlight"]', { hasText: "[[死信队列]]" })
        .first();
      const kafkaColor = await kafkaFull.getAttribute("data-color-index");
      expect(kafkaColor).toBeTruthy();
      expect(await kafkaAlias.getAttribute("data-color-index")).toBe(kafkaColor);
      expect(await dlqToken.getAttribute("data-color-index")).not.toBe(kafkaColor);

      await kafkaFull.click();
      await expect(sidePanel.getByTestId("doc-concept-reading-card")).toBeVisible();
      await expect(sidePanel.getByTestId("reading-card-summary")).toContainText("高吞吐");
      await expect(sidePanel.getByTestId("btn-reading-card-graph")).toBeVisible();
      await sidePanel.getByTestId("btn-clear-concept-highlight").click();

      // 3. AC-R3-02: Text selection -> side toolbar -> "关联已有" (zero flash-close + evidence highlight)
      const selectPhraseOnLine = async (lineNo: number, phrase: string) => {
        return page.evaluate(
          ({ targetLine, text }) => {
            const lineEl = document.querySelector(
              `[data-testid="document-preview"] [data-line-no="${targetLine}"]`,
            );
            if (!lineEl) throw new Error(`Line ${targetLine} not found`);
            const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT);
            let foundNode: Text | null = null;
            while (walker.nextNode()) {
              const cur = walker.currentNode as Text;
              if (cur.textContent?.includes(text)) {
                foundNode = cur;
                break;
              }
            }
            if (!foundNode || !foundNode.textContent) {
              throw new Error(`Phrase "${text}" not found on line ${targetLine}`);
            }
            const start = foundNode.textContent.indexOf(text);
            const range = document.createRange();
            range.setStart(foundNode, start);
            range.setEnd(foundNode, start + text.length);
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(range);
            const r = range.getBoundingClientRect();
            document
              .querySelector('[data-testid="document-preview"]')
              ?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
          },
          { targetLine: lineNo, text: phrase },
        );
      };

      const phraseRect = await selectPhraseOnLine(15, "主分区瓶颈");
      const toolbar = page.getByTestId("selection-floating-toolbar");
      await expect(toolbar).toBeVisible();
      const tbBox = await toolbar.boundingBox();
      expect(tbBox).not.toBeNull();
      expect(
        tbBox!.x >= phraseRect.right + 4 || tbBox!.x + tbBox!.width <= phraseRect.left - 4,
      ).toBe(true);

      await page.getByTestId("selection-link-existing-btn").click();
      await expect(page.getByTestId("selection-link-panel")).toBeVisible();
      await page.getByTestId("selection-link-concept-select").click();
      await page.locator(".ant-select-item-option", { hasText: "Apache Kafka" }).first().click();
      await expect(page.getByTestId("selection-link-panel")).toBeVisible();
      await page.getByTestId("btn-confirm-link-existing").click();
      await expect(toolbar).toHaveCount(0);
      await expect(
        preview.locator('[data-testid="wikilink-highlight"][data-match-source="evidence"]', {
          hasText: "主分区瓶颈",
        }),
      ).toBeVisible();

      // 4. AC-R3-02 + AC-R1-03: Text selection -> "新建概念" + one-click source tag reuse -> zero source .md write
      await selectPhraseOnLine(15, "顺序写优化");
      await expect(page.getByTestId("selection-create-concept-btn")).toBeVisible();
      await page.getByTestId("selection-create-concept-btn").click();
      await expect(page.getByTestId("quick-create-concept-form")).toBeVisible();

      const tagSuggestions = page.getByTestId("quick-create-tag-suggestions");
      await expect(tagSuggestions).toBeVisible();
      await tagSuggestions.getByRole("button", { name: /架构实践/ }).click();
      await page
        .getByTestId("quick-create-summary-input")
        .fill("通过顺序追加写替代随机写入提升吞吐的核心机制。");
      await page
        .getByTestId("quick-keypoint-input-0")
        .fill("大幅降低磁盘寻道开销，适合日志型消息存储");
      await page.getByTestId("btn-submit-quick-create-concept").click();

      await expect(page.getByTestId("btn-save-concept")).toBeVisible();
      await page.locator(".ant-drawer-close").click();
      await expect(page.getByTestId("doc-concept-drawer")).toHaveCount(0);
      await page.waitForTimeout(250);

      // 5. AC-R3-03: Real mouse drag across already-highlighted pill -> "另建" -> auto-focused name & suffix hint
      const seqPill = preview
        .locator('[data-testid="wikilink-highlight"][data-match-source="evidence"]', {
          hasText: "顺序写优化",
        })
        .first();
      const seqBox = await seqPill.boundingBox();
      expect(seqBox).not.toBeNull();
      await page.mouse.move(seqBox!.x + 3, seqBox!.y + seqBox!.height / 2);
      await page.mouse.down();
      await page.mouse.move(seqBox!.x + seqBox!.width - 3, seqBox!.y + seqBox!.height / 2, {
        steps: 8,
      });
      await page.mouse.up();

      await expect(toolbar).toBeVisible();
      await expect(page.getByTestId("selection-inspect-existing-btn")).toContainText("顺序写优化");
      await page.getByTestId("selection-create-disambiguated-btn").click();
      await expect(page.getByTestId("quick-create-disambiguation-hint")).toContainText(
        "顺序写优化",
      );
      await expect(page.getByTestId("quick-create-name-input")).toBeFocused();
      await page.locator(".ant-drawer-close").click();

      // Original Markdown file MUST remain byte-for-byte untouched throughout the entire Scenario 6 flow
      expect(Buffer.compare(fs.readFileSync(noteAbs), originalBytes)).toBe(0);
    } finally {
      await stack.stop();
    }
  });
});
