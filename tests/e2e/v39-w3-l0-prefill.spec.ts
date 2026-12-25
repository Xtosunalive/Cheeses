import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { Page } from "@playwright/test";
import { API_PATHS, SummaryQueueStatusSchema } from "../../packages/shared/src/index.js";
import { expect, startIsolatedFullStack, test } from "./browser-helpers.js";
import { getDocumentsTreeViaApi, scanLibraryViaApi } from "./fixtures.js";

const EXPECTED_L0 = "L0自动摘要：排练厅幂等键与重试窗口核心说明";

const READY_MD = [
  "# 幂等与重试说明",
  "",
  "本文记录 [[幂等键机制]] 与 重试窗口 的线上策略边界。",
].join("\n");

const NO_L0_MD = ["# 未授权摘要目录笔记", "", "这里记录 未摘要术语 的零摘要留空验证。"].join("\n");

async function startMockSummaryLlmServer() {
  let chatCalls = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const urlPath = (req.url ?? "").split("?")[0] ?? "";
      if (urlPath.endsWith("/chat/completions")) {
        chatCalls += 1;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: "mock-w3-summary",
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    l0: EXPECTED_L0,
                    l1_facts: ["幂等窗口 300s"],
                  }),
                },
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Mock summary LLM server failed to bind");
  }
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    chatCallCount: () => chatCalls,
    stop: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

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

test.describe("cheeses v3.9 W3 L0 简介预填浏览器冒烟（ADR-129 / AC-R2-13）", () => {
  test("待确认概念与划词新建概念自动预填已就绪 L0、要点选填可提交、无 L0 静默留空且零额外调模", async ({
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

    const mockAi = await startMockSummaryLlmServer();
    const stack = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      prepareVault(vaultDir) {
        fs.mkdirSync(path.join(vaultDir, "notes"), { recursive: true });
        fs.mkdirSync(path.join(vaultDir, "other"), { recursive: true });
        fs.writeFileSync(path.join(vaultDir, "notes/idempotency.md"), READY_MD, "utf8");
        fs.writeFileSync(path.join(vaultDir, "other/no-summary.md"), NO_L0_MD, "utf8");
      },
    });

    try {
      await scanLibraryViaApi(stack.apiBaseUrl, stack.vault);
      const tree = await getDocumentsTreeViaApi(stack.apiBaseUrl, stack.vault);
      const readyDoc = tree.items.find((item) => item.relative_path.endsWith("idempotency.md"));
      const noL0Doc = tree.items.find((item) => item.relative_path.endsWith("no-summary.md"));
      expect(readyDoc).toBeTruthy();
      expect(noL0Doc).toBeTruthy();

      // 配置本机摘要槽位并开启 notes 目录持续许可，跑真实增量队列生成 L0
      const patchModelsRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.SETTINGS_AI_MODELS}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          overrides: {
            summary: { base_url: mockAi.baseUrl, model: "mock-summary-7b", api_key: "" },
          },
        }),
      });
      expect(patchModelsRes.status).toBe(200);

      const enableConsentRes = await fetch(
        `${stack.apiBaseUrl}${API_PATHS.SETTINGS_SUMMARY_CONSENT_ENABLE}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ local_dir_prefixes: ["notes"] }),
        },
      );
      expect(enableConsentRes.status).toBe(200);

      const runQueueRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.SUMMARY_QUEUE_RUN}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ document_ids: [readyDoc!.id] }),
      });
      expect(runQueueRes.status).toBe(200);

      await expect
        .poll(
          async () => {
            const res = await fetch(`${stack.apiBaseUrl}${API_PATHS.SUMMARY_QUEUE_STATUS}`);
            const status = SummaryQueueStatusSchema.parse(await res.json());
            return status.state;
          },
          { timeout: 15_000 },
        )
        .toBe("completed");

      const callsAfterQueue = mockAi.chatCallCount();
      expect(callsAfterQueue).toBeGreaterThanOrEqual(1);

      await page.setViewportSize({ width: 1366, height: 768 });

      // 1. 划词新建概念：有已就绪 L0 时自动预填，要点留空可直接提交
      await page.goto(`${stack.webBaseUrl}/#/sources/${encodeURIComponent(readyDoc!.id)}`, {
        waitUntil: "networkidle",
      });
      await expect(page.getByTestId("document-preview")).toBeVisible();
      await selectTermInLine(page, 3, "重试窗口");
      await page.getByTestId("selection-create-concept-btn").click();
      await expect(page.getByTestId("quick-create-concept-form")).toBeVisible();
      const quickSummary = page.getByTestId("quick-create-summary-input");
      await expect(quickSummary).toHaveValue(EXPECTED_L0);
      const shotDir = process.env.W3_SCREENSHOT_DIR;
      if (shotDir) {
        fs.mkdirSync(shotDir, { recursive: true });
        await ensureTheme(page, false);
        await page.waitForTimeout(350);
        await page.screenshot({ path: path.join(shotDir, "w3-quick-create-l0-light.png") });
        await ensureTheme(page, true);
        await page.screenshot({ path: path.join(shotDir, "w3-quick-create-l0-dark.png") });
        await ensureTheme(page, false);
      }
      await quickSummary.fill(`${EXPECTED_L0}（手工微调）`);
      await page.getByTestId("btn-submit-quick-create-concept").click();
      await expect(page.getByTestId("quick-create-concept-form")).toBeHidden({ timeout: 10_000 });

      // 2. 划词新建概念：无 L0 文档自然留空且无错误条
      await page.goto(`${stack.webBaseUrl}/#/sources/${encodeURIComponent(noL0Doc!.id)}`, {
        waitUntil: "networkidle",
      });
      await expect(page.getByTestId("document-preview")).toBeVisible();
      await selectTermInLine(page, 3, "未摘要术语");
      await page.getByTestId("selection-create-concept-btn").click();
      await expect(page.getByTestId("quick-create-concept-form")).toBeVisible();
      await page.waitForTimeout(300);
      await expect(page.getByTestId("quick-create-summary-input")).toHaveValue("");
      await expect(page.getByTestId("quick-create-form-error")).toHaveCount(0);

      // 3. 待确认概念详情：只读预填首条可见证据原段已就绪 L0，要点留空直接确认落盘
      await page.goto(
        `${stack.webBaseUrl}/#/glossary/pending/${encodeURIComponent("幂等键机制")}`,
        { waitUntil: "networkidle" },
      );
      await expect(page.getByTestId("pending-concept-detail")).toBeVisible();
      const pendingSummary = page.getByTestId("pending-summary-input");
      await expect(pendingSummary).toHaveValue(EXPECTED_L0);
      if (shotDir) {
        await ensureTheme(page, false);
        await page.screenshot({ path: path.join(shotDir, "w3-pending-detail-l0-light.png") });
        await ensureTheme(page, true);
        await page.screenshot({ path: path.join(shotDir, "w3-pending-detail-l0-dark.png") });
        await ensureTheme(page, false);
      }
      await page.getByTestId("btn-confirm-concept").click();
      await expect(page.getByTestId("pending-concept-detail")).toBeHidden({ timeout: 10_000 });

      // 4. 整个预填与确认流程零额外调模、零控制台报错
      expect(mockAi.chatCallCount()).toBe(callsAfterQueue);
      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await stack.stop();
      await mockAi.stop();
    }
  });
});
