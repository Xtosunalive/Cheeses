import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { Page } from "@playwright/test";
import {
  API_PATHS,
  ContextLayerSummarySchema,
  apiPathHelpers,
} from "../../packages/shared/src/index.js";
import { expect, startIsolatedFullStack, test } from "./browser-helpers.js";
import { addIgnorePathViaApi, getDocumentsTreeViaApi, scanLibraryViaApi } from "./fixtures.js";

const DOC_READY_MD = [
  "# 幂等与重试说明",
  "",
  "本文记录 [[幂等键机制]] 与 重试窗口 的线上策略边界，防止重复投递。",
].join("\n");

const DOC_EXCLUDED_MD = ["# 内部排除文档", "", "这里记录 内部术语 的隐私与排除验证。"].join("\n");

async function startMockOnDemandAiServer() {
  let chatCalls = 0;
  let forceError = false;
  let round = 0;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const urlPath = (req.url ?? "").split("?")[0] ?? "";
      if (!urlPath.endsWith("/chat/completions")) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not_found" }));
        return;
      }
      chatCalls += 1;
      if (forceError) {
        res.writeHead(502, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "mock upstream error" } }));
        return;
      }
      round += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: `mock-v310-w3-${round}`,
          choices: [
            {
              message: {
                content: JSON.stringify({
                  l0: `按需生成第${round}版：幂等键与重试窗口策略说明`,
                  l1_facts: [`第${round}版要点：幂等窗口 300 秒内去重`],
                }),
              },
            },
          ],
        }),
      );
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Mock AI server failed to bind");
  }
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    chatCallCount: () => chatCalls,
    setForceError: (next: boolean) => {
      forceError = next;
    },
    stop: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

async function selectTermInLine(page: Page, lineNo: number, term: string): Promise<void> {
  await page
    .locator(`[data-testid="document-preview"] [data-line-no="${lineNo}"]`)
    .waitFor({ state: "visible", timeout: 10_000 });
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

test.describe("cheeses v3.10 W3 1A 按需即时 AI 交互 E2E", () => {
  test("未配模型与排除文档静默/清晰提示；配模后搜索摘要、划词新建与待确认概念按需生成与重算", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const mockAi = await startMockOnDemandAiServer();
    const stack = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      prepareVault(vaultDir) {
        fs.mkdirSync(path.join(vaultDir, "notes"), { recursive: true });
        fs.mkdirSync(path.join(vaultDir, "secret"), { recursive: true });
        fs.writeFileSync(path.join(vaultDir, "notes/idempotency.md"), DOC_READY_MD, "utf8");
        fs.writeFileSync(path.join(vaultDir, "secret/excluded.md"), DOC_EXCLUDED_MD, "utf8");
      },
    });

    try {
      await addIgnorePathViaApi(stack.apiBaseUrl, stack.vault, { path_prefix: "secret/" });
      await scanLibraryViaApi(stack.apiBaseUrl);
      const tree = await getDocumentsTreeViaApi(stack.apiBaseUrl, stack.vault, {
        include_blacklisted: true,
      });
      const readyDoc = tree.items.find((item) => item.relative_path.endsWith("idempotency.md"));
      const excludedDoc = tree.items.find((item) => item.relative_path.endsWith("excluded.md"));
      expect(readyDoc).toBeTruthy();
      expect(excludedDoc).toBeTruthy();

      const searchRes = await fetch(
        `${stack.apiBaseUrl}${API_PATHS.PASSAGES_SEARCH}?q=${encodeURIComponent("重试窗口")}&limit=10`,
      );
      expect(searchRes.status).toBe(200);
      const searchJson = (await searchRes.json()) as {
        items: Array<{ passage_id: string; document_id: string }>;
      };
      const readyPassage = searchJson.items.find((item) => item.document_id === readyDoc!.id);
      expect(readyPassage).toBeTruthy();

      // 1. 未配对话模型：划词新建静默留空且无重算按钮，搜索展开提示前往「设置 → 模型与索引」配置（零外发）
      await page.setViewportSize({ width: 1366, height: 768 });
      await page.goto(`${stack.webBaseUrl}/#/sources/${encodeURIComponent(readyDoc!.id)}`, {
        waitUntil: "networkidle",
      });
      await selectTermInLine(page, 3, "重试窗口");
      await page.getByTestId("selection-create-concept-btn").click();
      await expect(page.getByTestId("quick-create-concept-form")).toBeVisible();
      await expect(page.getByTestId("quick-create-summary-input")).toHaveValue("");
      await expect(page.getByTestId("quick-create-summary-regenerate")).toHaveCount(0);

      await page.goto(`${stack.webBaseUrl}/#/search?q=${encodeURIComponent("重试窗口")}`, {
        waitUntil: "networkidle",
      });
      await page
        .getByTestId(`search-passage-card-${readyPassage!.passage_id}`)
        .getByTestId(`passage-summary-trigger-${readyPassage!.passage_id}`)
        .click();
      await expect(
        page.getByTestId(`passage-summary-unauthorized-${readyPassage!.passage_id}`),
      ).toContainText("未配置对话模型，请先在「设置 → 模型与索引」中配置");
      expect(mockAi.chatCallCount()).toBe(0);

      // 2. 配置对话模型并验证搜索原段按需摘要、缓存命中与 force: true 重算 + 失败重试
      const patchRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.SETTINGS_AI_MODELS}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          default_model: { base_url: mockAi.baseUrl, model: "mock-chat-7b", api_key: "" },
        }),
      });
      expect(patchRes.status).toBe(200);

      // 2a. 排除文档零外发且静默留空（API 返回 no_match，前端访问不泄漏正文且零外发）
      const excludedGenRes = await fetch(
        `${stack.apiBaseUrl}${apiPathHelpers.documentSummaryAtLineGenerate(excludedDoc!.id)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ line: 3, force: false }),
        },
      );
      expect(excludedGenRes.status).toBe(200);
      const excludedSummary = ContextLayerSummarySchema.parse(await excludedGenRes.json());
      expect(excludedSummary.status).toBe("no_match");
      expect(excludedSummary.l0).toBeNull();
      expect(excludedSummary.l1_facts).toEqual([]);
      await page.goto(`${stack.webBaseUrl}/#/sources/${encodeURIComponent(excludedDoc!.id)}`, {
        waitUntil: "networkidle",
      });
      await expect(page.getByTestId("document-preview")).toHaveCount(0);
      await expect(page.locator("body")).not.toContainText("内部术语");
      expect(mockAi.chatCallCount()).toBe(0);

      // 2b. 搜索原段展开即按需生成，点击重新生成触发 force: true，点击行号跳 L2 原文
      await page.goto(`${stack.webBaseUrl}/#/search?q=${encodeURIComponent("重试窗口")}`, {
        waitUntil: "networkidle",
      });
      const card = page.getByTestId(`search-passage-card-${readyPassage!.passage_id}`);
      await card.getByTestId(`passage-summary-trigger-${readyPassage!.passage_id}`).click();
      const readySummary = card.getByTestId(`passage-summary-ready-${readyPassage!.passage_id}`);
      await expect(readySummary).toContainText("按需生成第1版");
      expect(mockAi.chatCallCount()).toBe(1);

      await card.getByTestId(`passage-summary-regenerate-${readyPassage!.passage_id}`).click();
      await expect(readySummary).toContainText("按需生成第2版");
      expect(mockAi.chatCallCount()).toBe(2);

      // 模型故障时点重算走中文错误提示 + 重试恢复
      mockAi.setForceError(true);
      await card.getByTestId(`passage-summary-regenerate-${readyPassage!.passage_id}`).click();
      const failedAlert = card.getByTestId(`passage-summary-failed-${readyPassage!.passage_id}`);
      await expect(failedAlert).toBeVisible();
      await expect(failedAlert).not.toContainText("AI_ENDPOINT_ERROR");
      mockAi.setForceError(false);
      await card.getByTestId(`passage-summary-retry-failed-${readyPassage!.passage_id}`).click();
      await expect(readySummary).toContainText("按需生成第3版");

      // 3. 划词新建概念命中缓存秒填 + 重新生成触发 force: true + 落盘
      await page.goto(`${stack.webBaseUrl}/#/sources/${encodeURIComponent(readyDoc!.id)}`, {
        waitUntil: "networkidle",
      });
      await selectTermInLine(page, 3, "重试窗口");
      await page.getByTestId("selection-create-concept-btn").click();
      const quickSummary = page.getByTestId("quick-create-summary-input");
      await expect(quickSummary).toHaveValue("按需生成第3版：幂等键与重试窗口策略说明");
      await page.getByTestId("quick-create-summary-regenerate").click();
      await expect(quickSummary).toHaveValue("按需生成第4版：幂等键与重试窗口策略说明");
      await page.getByTestId("btn-submit-quick-create-concept").click();
      await expect(page.getByTestId("quick-create-concept-form")).toBeHidden({ timeout: 10_000 });

      // 4. 待确认概念详情按需预填 + 重新生成 + 确认落盘
      await page.goto(
        `${stack.webBaseUrl}/#/glossary/pending/${encodeURIComponent("幂等键机制")}`,
        { waitUntil: "networkidle" },
      );
      const pendingSummary = page.getByTestId("pending-summary-input");
      await expect(pendingSummary).toHaveValue("按需生成第4版：幂等键与重试窗口策略说明");
      await page.getByTestId("pending-summary-regenerate").click();
      await expect(pendingSummary).toHaveValue("按需生成第5版：幂等键与重试窗口策略说明");
      await page.getByTestId("btn-confirm-concept").click();
      await expect(page.getByTestId("pending-concept-detail")).toBeHidden({ timeout: 10_000 });
    } finally {
      await stack.stop();
      await mockAi.stop();
    }
  });
});
