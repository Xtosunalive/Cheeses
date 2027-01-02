import fs from "node:fs";
import path from "node:path";
import {
  type IsolatedFullStackHandle,
  appToast,
  clickCapsuleCalibrate,
  expect,
  expectSyncIconRetired,
  fillFirstKeyPoint,
  navContainer,
  navigateToView,
  startIsolatedFullStack,
  summaryInput,
  test,
} from "./browser-helpers.js";
import {
  INITIAL_KAFKA_NOTE_PATH,
  assertNoPathLeakage,
  seedExcludedNoiseFiles,
  seedInitialConcept,
  seedSampleNotes,
} from "./fixtures.js";

test.describe("cheeses 0.2 基线浏览器级红队 E2E（隔离临时库 + 动态空闲端口）", () => {
  test("1. 空库双引导与 3 入口外壳边界（顶栏同步图标退役 + 底部齿轮设置入口 + 无筛选与规则偷跑）", async ({
    page,
  }) => {
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      seedExcludedNoise: false,
    });

    try {
      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
      // v3.16 W2（AC-R7-13）：默认落地 #/search，空库引导同时覆盖 #/search 与 #/glossary
      await expect(page.getByTestId("empty-library-state")).toBeVisible();
      await page.goto(`${stack.webBaseUrl}#/glossary`, { waitUntil: "networkidle" });

      // ADR-054①：顶栏同步状态图标正式退役删除（sync-* 挂点 0 匹配），仅留 ⌘K 与主题切换；
      // M5 撤除的手动 [扫描目录]/[重建索引] 按钮同样不得在顶栏复活
      await expectSyncIconRetired(page);
      const topBar = page.getByTestId("app-top-bar");
      await expect(topBar.getByTestId("action-scan-library")).toHaveCount(0);
      await expect(topBar.getByTestId("action-rebuild-index")).toHaveCount(0);
      await expect(topBar.getByRole("button", { name: /扫描目录/ })).toHaveCount(0);
      await expect(topBar.getByRole("button", { name: /重建索引/ })).toHaveCount(0);

      // ADR-045 外壳接缝：主导航为 48px 悬停展开 NavRail，默认仅显图标，悬停展开后验证 3 入口文案
      const nav = navContainer(page);
      if (!(await nav.getByText("概念库").first().isVisible())) {
        await nav.hover();
      }
      await expect(nav.getByRole("menuitem", { name: "概念库" })).toBeVisible();
      await expect(nav.getByRole("menuitem", { name: "图谱" })).toBeVisible();
      await expect(nav.getByRole("menuitem", { name: "数据源" })).toBeVisible();
      await expect(nav.getByText("概念库")).toBeVisible();
      await expect(nav.getByText("图谱")).toBeVisible();
      await expect(nav.getByText("数据源")).toBeVisible();
      // ADR-054②：底部齿轮「设置」入口为 v1.0 正式入口（nav-settings），0.2 的反偷跑断言随之翻转
      await expect(nav.getByRole("menuitem", { name: "设置" })).toBeVisible();
      await expect(page.getByTestId("nav-settings")).toBeVisible();
      await page.mouse.move(720, 400);

      // 0.2 已淘汰视图严禁复活（筛选与规则/独立设置大页按钮形态仍为 0）
      await expect(page.getByRole("button", { name: /筛选与规则/ })).toHaveCount(0);
      await expect(nav.getByRole("menuitem", { name: /筛选与规则/ })).toHaveCount(0);
      await expect(page.getByRole("link", { name: /筛选与规则/ })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^设置$/ })).toHaveCount(0);
      await expect(page.getByRole("link", { name: /^设置$/ })).toHaveCount(0);

      // Empty vault dual guidance (AC-R7-01 / 剧本 8：register 导入入口已废除，实时监听取代)
      await expect(page.getByTestId("empty-library-state")).toBeVisible();
      const importAction = page
        .getByRole("button", { name: /导入.*笔记/ })
        .or(page.getByText(/导入.*笔记/));
      await expect(importAction).toHaveCount(0);
      const createAction = page
        .getByRole("button", { name: /新建概念/ })
        .or(page.getByText(/手动新建概念/))
        .first();
      await expect(createAction).toBeVisible();
      await expect(page.getByTestId("empty-view-documents")).toBeVisible();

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
      // Open empty glossary first to verify real empty -> seeded transition
      await page.goto(`${stack.webBaseUrl}#/glossary`, { waitUntil: "networkidle" });
      await expect(page.getByTestId("empty-library-state")).toBeVisible();

      // Drop 3 pure MD notes + existing concept + excluded noise into isolated vault
      seedSampleNotes(stack.vault.dir);
      seedInitialConcept(stack.vault.dir);
      seedExcludedNoiseFiles(stack.vault.dir);

      // Step 1: 顶栏同步胶囊 [立即校准]（M5 已撤顶栏扫描按钮）
      await clickCapsuleCalibrate(page);

      // Step 2: Switch to "文档库" and verify 3 synced notes + wikilink preview
      // （ADR-077：树/列表展示层隐藏 .md 后缀，断言按无后缀显示名）
      await navigateToView(page, "数据源");
      await expect(page.getByText(/kafka/).first()).toBeVisible();
      await expect(page.getByText(/redis/).first()).toBeVisible();
      await expect(page.getByText(/draft/).first()).toBeVisible();
      await expect(page.getByText("Apache-Kafka")).toHaveCount(0);

      // Open notes/kafka.md detail preview and verify per-concept color coding + alias color sharing + bidirectional click reading card (0.1.5)
      await page.getByText(/kafka/).first().click();
      await expect(page.getByText(/已同步/).first()).toBeVisible();
      // M41：本文概念收进检查器「概念」页签
      const docSidePanel = page.getByTestId("side-panel");
      await docSidePanel.getByRole("tab", { name: "概念" }).click();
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
      // M41 验收修订：详情由正文词旁浮卡承载（互斥），右侧概念 Tab 仅导航清单
      const conceptHoverCard = page.getByTestId("concept-hover-card");
      await expect(conceptHoverCard).toBeVisible();
      await expect(conceptHoverCard).toContainText("高吞吐分布式消息系统");
      await expect(conceptHoverCard.getByTestId("hover-card-graph-btn")).toBeVisible();
      await docSidePanel.getByTestId("btn-clear-concept-highlight").click();
      await expect(conceptHoverCard).toHaveCount(0);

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

      // Drawer smoothly transitions to certified state (ADR-037 独立分框：默认只读阅读态) while source .md stays byte-for-byte untouched!
      await expect(page.getByTestId("btn-edit-concept")).toBeVisible();
      await expect(page.getByTestId("btn-save-concept")).toHaveCount(0);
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
      await expect(page.getByTestId("duplicate-concept-warning")).toContainText("顺序写压力");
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

      // Step 3 (0.1.4): Click "确认"（ADR-098 行尾轻量动作） on "死信队列" in Document SidePanel -> opens non-blocking right Drawer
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
      // MUST show "确认保存" and "忽略", MUST HIDE "保存"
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

      // 剧本 1（0.2 独立分框）：确认落盘后不再亮起待点「保存」，并弹自动消隐成功 Toast（替代 0.1 全宽横幅）
      await expect(saveBtn).toHaveCount(0);
      await expect(confirmBtn).toHaveCount(0);
      await expect(rejectBtn).toHaveCount(0);
      await expect(page.getByRole("button", { name: /删除概念/ })).toHaveCount(0);
      await expect(appToast(page)).toBeVisible();

      // Click "全屏打开概念页" in Drawer header -> opens full-page certified Concept Detail (默认阅读态)
      await page.getByTestId("btn-drawer-open-full-concept").click();
      await expect(page.getByTestId("certified-concept-detail")).toBeVisible();
      await expect(page.locator('[data-mode="read"]').first()).toBeVisible();
      await expect(page.getByTestId("btn-edit-concept")).toBeVisible();
      await expect(saveBtn).toHaveCount(0);
      await expect(confirmBtn).toHaveCount(0);
      await expect(rejectBtn).toHaveCount(0);

      // 0.2 阅读/编辑态分离：点「编辑」切表单态 → 改简介（脏态）→ 保存 → Toast + 回只读态
      await page.getByTestId("btn-edit-concept").click();
      await expect(page.locator('[data-mode="edit"]').first()).toBeVisible();
      await expect(page.getByTestId("btn-cancel-edit-concept")).toBeVisible();
      await summaryInput(page).fill(`${dlqSummary}（浏览器端编辑回写校验）`);
      await saveBtn.click();
      await expect(appToast(page)).toBeVisible();
      await expect(page.locator('[data-mode="read"]').first()).toBeVisible();
      await expect(page.locator('[data-mode="edit"]')).toHaveCount(0);

      // v1.2（ADR-068）分组视图：概念库为组卡 + 概念小卡，四格指标条随旧完整卡整链退役；
      // 状态表达收敛为纯色状态灯（title/aria-label 承载文案，状态文字仅概念详情页保留）。
      // Also verify full-page pending rejection of "测试噪音词"（待确认页签 = 紧凑行列表）
      await navigateToView(page, "概念库");
      const conceptGrid = page.getByTestId("concept-group-grid");
      await expect(conceptGrid).toBeVisible();
      const miniCards = conceptGrid.getByTestId("concept-card");
      await expect(miniCards.first()).toBeVisible();
      await expect(page.getByTestId("concept-card-metrics")).toHaveCount(0);
      await expect(miniCards.first().getByTestId("concept-card-status-dot")).toHaveAttribute(
        "aria-label",
        "已确认",
      );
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
      // AC-R7-07③：永久忽略升级为 Popconfirm（明确提示「以后不会再出现」），确认后才写驳回
      await page.getByTestId("btn-reject-concept").click();
      const rejectPopconfirm = page
        .locator(".ant-popover")
        .filter({ hasText: "确认永久忽略该待确认概念？" });
      await expect(rejectPopconfirm).toBeVisible();
      await expect(rejectPopconfirm).toContainText("以后不会再出现");
      await rejectPopconfirm.getByRole("button", { name: /永久忽略/ }).click();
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

      // Step 5: Modify notes/kafka.md on disk -> 胶囊校准 -> verify drift -> "已核对，更新基线" -> rescan clean
      const kafkaAbsPath = path.join(stack.vault.dir, "notes/kafka.md");
      fs.appendFileSync(kafkaAbsPath, "\n浏览器 E2E 源漂移验证追加段落。\n", "utf8");
      await clickCapsuleCalibrate(page);

      await navigateToView(page, "数据源");
      // ADR-079 收件箱总览：漂移文档进「待处理队列」，点行打开详情走「已核对，更新基线」
      const kafkaInboxRow = page.locator(
        '[data-testid="inbox-row"][data-doc-path="notes/kafka.md"]',
      );
      await expect(kafkaInboxRow).toBeVisible();
      await expect(kafkaInboxRow).toContainText("原文有改动，待重新同步");
      await kafkaInboxRow.click();

      const ackBtn = page.getByRole("button", { name: /已核对，更新基线/ });
      await expect(ackBtn).toBeVisible();
      await ackBtn.click();

      await expect(page.getByText(/已同步/).first()).toBeVisible();

      // Re-scan should NOT re-flag kafka.md as drifted
      await clickCapsuleCalibrate(page);
      await expect(page.getByRole("button", { name: /已核对，更新基线/ })).toHaveCount(0);

      // Step 6: Move unchanged notes/redis.md into subfolder -> scan preserves rejected 测试噪音词 (no re-confirmation)
      const redisOldAbs = path.join(stack.vault.dir, "notes/redis.md");
      const redisNewAbs = path.join(stack.vault.dir, "软件工程管理/redis.md");
      fs.mkdirSync(path.dirname(redisNewAbs), { recursive: true });
      fs.renameSync(redisOldAbs, redisNewAbs);
      await clickCapsuleCalibrate(page);
      // 0.2 分级轻通知：移动反馈走自动消隐 Toast（出现即可，不断言持久；移动后噪音词不复活见下断言）
      await expect(appToast(page)).toBeVisible();
      await navigateToView(page, "概念库");
      await pendingTab.click();
      await expect(page.getByText("测试噪音词")).toHaveCount(0);

      // Step 7 (ADR-058 / P0-1): Delete concept page in Obsidian -> watcher auto-evicts concept
      // within 2s without manual calibrate; certified tab no longer renders the deleted concept.
      fs.unlinkSync(path.join(stack.vault.dir, "concepts/死信队列.md"));
      await expect
        .poll(
          async () => {
            const res = await fetch(`${stack.apiBaseUrl}/api/concepts?status=certified`);
            const json = (await res.json()) as { items: Array<{ name: string }> };
            return json.items.some((item) => item.name === "死信队列");
          },
          { timeout: 5_000, message: "Obsidian 删除概念 md 后 watcher 必须在 5s 内自动清退" },
        )
        .toBe(false);
      await page.getByTestId("concept-tab-certified").click();
      await expect(page.getByText("死信队列")).toHaveCount(0);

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
      await clickCapsuleCalibrate(page);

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

      await clickCapsuleCalibrate(page);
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
      await clickCapsuleCalibrate(page);

      // Part B: Open certified Apache Kafka, edit on disk concurrently, click "保存" -> 409 dialog & zero overwrite
      // （0.2 独立分框：已确认概念默认只读态，须先点「编辑」进入表单态才能保存）
      const certifiedTab = page
        .getByRole("tab", { name: /已确认/ })
        .or(page.getByRole("button", { name: /已确认/ }))
        .first();
      await certifiedTab.click();
      await page.getByText("Apache Kafka").first().click();
      await expect(page.locator('[data-mode="read"]').first()).toBeVisible();
      await page.getByTestId("btn-edit-concept").click();
      await expect(page.locator('[data-mode="edit"]').first()).toBeVisible();
      await expect(page.getByTestId("btn-save-concept")).toBeVisible();

      const manualLine = "\nObsidian 并发手改保护标记：BROWSER_409_KEEP_ME\n";
      fs.appendFileSync(kafkaConceptAbs, manualLine, "utf8");
      const diskBytesBeforeSave = fs.readFileSync(kafkaConceptAbs);

      await summaryInput(page).fill("浏览器端未察觉磁盘并发修改而提交的简介。");
      await page.getByTestId("btn-save-concept").click();

      // Must present 409 conflict interception modal/prompt with reload option
      const reloadDiskAction = page
        .getByRole("button", { name: /刷新/ })
        .or(page.getByText(/刷新/))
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
      await clickCapsuleCalibrate(page);
      await navigateToView(page, "数据源");
      await page.getByText("scenario6-reading").first().click();

      const preview = page.getByTestId("document-preview");
      const sidePanel = page.getByTestId("side-panel");
      await expect(preview).toBeVisible();

      // 1. AC-R1-03 (M41 修订): 原文标签节随信息去重退役——YAML 标签归「文档属性」，
      // 行内 #tag 保留在用户正文；代码块内假标签不进任何属性聚合
      await expect(sidePanel.getByTestId("document-source-tags")).toHaveCount(0);
      const frontmatterSection = sidePanel.getByTestId("document-frontmatter-section");
      await expect(frontmatterSection).toBeVisible();
      await expect(frontmatterSection).toContainText("架构实践");
      await expect(frontmatterSection).toContainText("中间件");
      await expect(frontmatterSection).not.toContainText("代码块假标签");
      await expect(frontmatterSection).not.toContainText("高吞吐");
      await expect(preview).toContainText("#高吞吐");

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
      const kafkaHoverCard = page.getByTestId("concept-hover-card");
      await expect(kafkaHoverCard).toBeVisible();
      await expect(kafkaHoverCard).toContainText("高吞吐");
      await expect(kafkaHoverCard.getByTestId("hover-card-graph-btn")).toBeVisible();
      await sidePanel.getByTestId("btn-clear-concept-highlight").click();
      await expect(kafkaHoverCard).toHaveCount(0);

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

      // ADR-037：确认落盘后进入默认只读阅读态（仅显「编辑」，无「保存」）
      await expect(page.getByTestId("btn-edit-concept")).toBeVisible();
      await expect(page.getByTestId("btn-save-concept")).toHaveCount(0);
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
      await expect(page.getByTestId("duplicate-concept-warning")).toContainText("顺序写优化");
      await expect(page.getByTestId("quick-create-name-input")).toBeFocused();
      await page.locator(".ant-drawer-close").click();

      // Original Markdown file MUST remain byte-for-byte untouched throughout the entire Scenario 6 flow
      expect(Buffer.compare(fs.readFileSync(noteAbs), originalBytes)).toBe(0);
    } finally {
      await stack.stop();
    }
  });
});
