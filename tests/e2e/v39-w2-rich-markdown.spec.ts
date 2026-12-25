import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, startIsolatedFullStack, test } from "./browser-helpers.js";
import { getDocumentsTreeViaApi, scanLibraryViaApi } from "./fixtures.js";

const RICH_MD = [
  "# 排练厅出票幂等与退避策略",
  "",
  "本文记录 **去重机制** 与 [[幂等键]] 设计，外链 [运维手册](https://example.com/ops) 与危险链接 [拦截测试](javascript:alert(1))。",
  "",
  "## 重试窗口与策略矩阵",
  "",
  "### 参数对照",
  "",
  "| 策略项 | 默认值 | 说明 |",
  "| --- | --- | --- |",
  "| 幂等窗口 | 300s | 同键请求直接返回首单回执 |",
  "| 退避上限 | 3 次 | 指数间隔避免重试风暴 |",
  "",
  "> [!note] 队列去重说明",
  "> 同一排练批次内仅保留首个有效工单，其余重复提交只追加审计计数。",
  "",
  "> [!warning] 并发窗口边界",
  "> 若超过 `300s` 窗口仍收到相同批次号，系统将触发二次出票。",
  "",
  "- 校验工单头 `X-Idempotency-Key`",
  "  列表续行 **幂等续写** 说明",
  "- [x] 写入本地去重缓存",
  "- [ ] 超时工单转入人工复核",
  "",
  "1. 计算批次摘要",
  "2. 命中缓存则跳过打印",
  "",
  "```ts",
  "const key = buildIdempotencyKey(ticket.batchId);",
  "if (cache.has(key)) return cache.get(key);",
  "```",
  "",
  "![远程示意](https://example.com/probe.png) 与补充说明[^1]。",
  "",
  "[^1]: 脚注说明内容。",
].join("\n");

async function ensureTheme(page: Page, targetDark: boolean): Promise<void> {
  const toggle = page.getByTestId("action-toggle-theme");
  await toggle.waitFor({ state: "visible", timeout: 15_000 });
  for (let i = 0; i < 4; i++) {
    const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
    if (isDark === targetDark) return;
    await toggle.click();
    await page.waitForTimeout(150);
  }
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

test.describe("cheeses v3.9 W2 文档只读富渲染浏览器冒烟（#145 / ADR-129）", () => {
  test("GFM 表格/Callout/列表/代码块/防 XSS、行号定位高亮、表格与 Callout 内划词及源码切换", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error" && !msg.text().startsWith("Warning: [antd:")) {
        consoleErrors.push(msg.text());
      }
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    const stack = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      prepareVault(vaultDir) {
        const notesDir = path.join(vaultDir, "notes");
        fs.mkdirSync(notesDir, { recursive: true });
        fs.writeFileSync(path.join(notesDir, "rich-ops.md"), RICH_MD, "utf8");
      },
    });

    try {
      await scanLibraryViaApi(stack.apiBaseUrl, stack.vault);
      const tree = await getDocumentsTreeViaApi(stack.apiBaseUrl, stack.vault);
      const doc = tree.items.find((item) => item.relative_path.endsWith("rich-ops.md"));
      expect(doc).toBeTruthy();

      await page.setViewportSize({ width: 1366, height: 768 });
      await page.goto(`${stack.webBaseUrl}/#/sources/${encodeURIComponent(doc!.id)}?line=11`, {
        waitUntil: "networkidle",
      });

      const preview = page.getByTestId("document-preview");
      await expect(preview).toBeVisible();

      // 1. 块级富渲染元素存在且防 XSS 生效
      await expect(preview.locator("h2")).toContainText("排练厅出票幂等与退避策略");
      await expect(preview.locator("table")).toBeVisible();
      await expect(preview.locator("pre")).toBeVisible();
      await expect(preview.locator('input[type="checkbox"]')).toHaveCount(2);
      await expect(preview.locator('a[href^="javascript:"]')).toHaveCount(0);
      await expect(preview.locator('a[href="https://example.com/ops"]')).toBeVisible();
      // 远程图片默认不自动外发加载，点击后带 no-referrer 加载；GFM 脚注正常呈现
      await expect(preview.locator("img")).toHaveCount(0);
      await expect(preview.getByTestId("rich-image-remote-placeholder")).toBeVisible();
      await expect(preview.getByTestId("rich-footnote-ref")).toBeVisible();
      await expect(preview.getByTestId("rich-footnote-def")).toBeVisible();

      // 2. 精确行号定位高亮（L11 表格行）
      await expect(preview.locator('tr[data-line-no="11"]')).toHaveAttribute(
        "data-highlighted",
        "true",
      );

      // 3. 表格单元格内划词弹出工具条，Callout 正文内划词弹出工具条
      await selectTermInLine(page, 11, "幂等窗口");
      await expect(page.getByTestId("selection-floating-toolbar")).toBeVisible();
      await page.keyboard.press("Escape");

      await selectTermInLine(page, 15, "有效工单");
      await expect(page.getByTestId("selection-floating-toolbar")).toBeVisible();
      await page.keyboard.press("Escape");

      // 4. 列表续行（L21）定位高亮（R1 回归）
      await page.goto(`${stack.webBaseUrl}/#/sources/${encodeURIComponent(doc!.id)}?line=21`, {
        waitUntil: "networkidle",
      });
      await expect(preview.locator('[data-line-no="21"]')).toHaveAttribute(
        "data-highlighted",
        "true",
      );

      // 5. 浅/深主题与 1024px 窄窗零溢出（滚动至图片占位与脚注处实拍，确保新增元素入镜）
      const shotDir = process.env.W2_SCREENSHOT_DIR;
      if (shotDir) fs.mkdirSync(shotDir, { recursive: true });
      await preview.getByTestId("rich-footnote-def").scrollIntoViewIfNeeded();

      await ensureTheme(page, false);
      const lightOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 2,
      );
      expect(lightOverflow).toBe(true);
      if (shotDir) {
        await page.screenshot({
          path: path.join(shotDir, "w2-rich-doc-light-1366x768.png"),
          fullPage: true,
        });
      }

      await ensureTheme(page, true);
      const darkOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 2,
      );
      expect(darkOverflow).toBe(true);
      if (shotDir) {
        await page.screenshot({
          path: path.join(shotDir, "w2-rich-doc-dark-1366x768.png"),
          fullPage: true,
        });
      }

      await page.setViewportSize({ width: 1024, height: 720 });
      await page.waitForTimeout(150);
      await preview.getByTestId("rich-footnote-def").scrollIntoViewIfNeeded();
      const narrowOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 2,
      );
      expect(narrowOverflow).toBe(true);
      if (shotDir) {
        await page.screenshot({
          path: path.join(shotDir, "w2-rich-doc-dark-1024x720.png"),
          fullPage: true,
        });
      }

      // 5. 切换 Markdown 源码与返回实时预览
      const seg = page.getByTestId("document-view-mode-segmented");
      await seg.getByTitle("Markdown 源码").click();
      await expect(page.getByTestId("document-markdown-source")).toBeVisible();
      await seg.getByTitle("实时预览").click();
      await expect(preview).toBeVisible();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await stack.stop();
    }
  });
});
