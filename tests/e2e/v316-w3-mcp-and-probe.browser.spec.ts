import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { API_PATHS } from "../../packages/shared/src/index.js";
import { appToast, expect, test } from "./browser-helpers.js";
import {
  type IsolatedFullStackHandle,
  scanLibraryViaApi,
  startIsolatedFullStack,
  writeTextFile,
} from "./fixtures.js";

async function assertNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    metrics.scrollWidth,
    `${label} 出现横向溢出 (scrollWidth=${metrics.scrollWidth} > clientWidth=${metrics.clientWidth})`,
  ).toBeLessThanOrEqual(metrics.clientWidth + 1);
}

interface MockOllamaServer {
  readonly port: number;
  readonly stop: () => Promise<void>;
}

async function startMockOllamaServer(): Promise<MockOllamaServer> {
  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/api/tags") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          models: [
            { name: "bge-m3:latest", size: 1_200_000_000 },
            { name: "qwen2.5:7b", size: 4_700_000_000 },
          ],
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;

  return {
    port: addr.port,
    stop: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

test.describe("v3.16 W3 MCP 快速接入双页签、一次性令牌弹窗与本地模型探测 E2E", () => {
  test("0 概念用户 3 步首连、一次性令牌销毁、无明文占位符与 search_memory 综合测试", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);

    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      prepareVault: (vaultDir) => {
        writeTextFile(
          vaultDir,
          "工程复盘/redis-cache.md",
          [
            "# Redis 缓存雪崩复盘",
            "",
            "当大量缓存键在同一时刻过期时，瞬时回源请求会击穿数据库并引发缓存雪崩。",
            "缓解策略包括为过期时间增加随机抖动以及启用多级本地缓存。",
            "",
          ].join("\n"),
        );
        writeTextFile(
          vaultDir,
          "私人日记/secret.md",
          [
            "# 私人日记",
            "",
            "SecretDiaryToken999 缓存雪崩私人备忘，绝不应通过 MCP 对外暴露。",
            "",
          ].join("\n"),
        );
      },
    });

    try {
      // 拉黑私人日记目录并重扫
      const ignoreRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.SETTINGS_IGNORE_PATHS}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ source_root: "default", path_prefix: "私人日记" }),
      });
      expect(ignoreRes.ok).toBe(true);
      await scanLibraryViaApi(stack.apiBaseUrl);

      // 打开 #/settings/mcp：默认在「快速接入」页签，可见 3 步状态条
      await page.goto(`${stack.webBaseUrl}/#/settings/mcp`, { waitUntil: "networkidle" });
      await expect(page.getByTestId("settings-mcp-panel")).toBeVisible();
      await expect(page.getByTestId("mcp-3step-guide")).toBeVisible();
      await expect(page.getByTestId("mcp-3step-item-1")).toHaveAttribute("data-step-done", "false");
      await expect(page.getByTestId("mcp-3step-item-2")).toHaveAttribute("data-step-done", "false");
      await expect(page.getByTestId("mcp-3step-item-3")).toHaveAttribute("data-step-done", "false");

      // 步骤 1：开启目录开放开关，勾选「工程复盘」并保存；「私人日记」保持禁用
      const exposureSwitch = page.getByTestId("mcp-passage-exposure-switch");
      await expect(exposureSwitch).toHaveAttribute("aria-checked", "false");
      await exposureSwitch.click();
      await expect(exposureSwitch).toHaveAttribute("aria-checked", "true");

      const privateDirNode = page.getByTestId("mcp-exposure-dir-私人日记");
      await expect(privateDirNode).toHaveAttribute("data-excluded", "true");
      const privateCheckbox = privateDirNode.locator(
        "xpath=ancestor::div[contains(@class,'ant-tree-treenode')]//span[@role='checkbox']",
      );
      await expect(privateCheckbox).toHaveClass(/ant-tree-checkbox-disabled/);

      const reviewCheckbox = page
        .getByTestId("mcp-exposure-dir-工程复盘")
        .locator(
          "xpath=ancestor::div[contains(@class,'ant-tree-treenode')]//span[@role='checkbox']",
        );
      await reviewCheckbox.click();

      const [savePolicyRes] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(API_PATHS.SETTINGS_ACCESS_POLICY) &&
            res.request().method() === "PATCH",
        ),
        page.getByTestId("btn-save-mcp-passage-exposure").click(),
      ]);
      expect(savePolicyRes.ok()).toBe(true);
      await expect(page.getByTestId("mcp-3step-item-1")).toHaveAttribute("data-step-done", "true");

      // 步骤 2：不选任何知识域，填入名称「Claude Code 本地」生成令牌
      await page.getByTestId("mcp-token-name-input").fill("Claude Code 本地");
      await page.getByTestId("btn-create-mcp-token").click();

      const createdModal = page.getByRole("dialog", { name: /访问令牌已生成/ });
      await expect(createdModal).toBeVisible({ timeout: 15_000 });
      const plainToken = (await page.getByTestId("mcp-token-created-plaintext").innerText()).trim();
      expect(plainToken.length).toBeGreaterThan(8);

      const oncePayload = page.getByTestId("mcp-token-once-payload");
      await expect(oncePayload).toContainText("claude mcp add");
      await expect(oncePayload).toContainText(plainToken);

      await page.getByTestId("mcp-token-once-tabs").getByText(".mcp.json 配置").click();
      await expect(oncePayload).toContainText('"mcpServers"');
      await expect(oncePayload).toContainText(plainToken);
      await expect(page.getByTestId("mcp-token-once-scope")).toContainText("工程复盘");
      await expect(page.getByTestId("mcp-token-once-scope")).toContainText("只读");

      // 关闭一次性弹窗，明文不再存在于 DOM
      await page.getByTestId("btn-close-created-token").click();
      await expect(createdModal).toBeHidden();
      await expect(page.locator("body")).not.toContainText(plainToken);
      await expect(page.getByTestId("mcp-3step-item-2")).toHaveAttribute("data-step-done", "true");

      // 切至「高级与运行」页签，查看常规配置弹窗，断言仅含占位符、绝不含明文令牌
      await page.getByRole("tab", { name: "高级与运行", exact: true }).click();
      await page.getByTestId("btn-mcp-quick-connect-open").click();
      const quickConnectModal = page.getByRole("dialog", { name: /快速接入配置/ });
      await expect(quickConnectModal).toBeVisible();
      await expect(page.getByTestId("mcp-quick-connect-cli")).toContainText("<YOUR_MCP_TOKEN>");
      await expect(quickConnectModal).not.toContainText(plainToken);

      await page.getByTestId("mcp-quick-connect-tabs").getByText("通用 JSON").click();
      await expect(page.getByTestId("mcp-quick-connect-json")).toContainText("<YOUR_MCP_TOKEN>");
      await expect(quickConnectModal).not.toContainText(plainToken);

      await page.keyboard.press("Escape");
      await expect(quickConnectModal).toBeHidden();

      // 切回「快速接入」，步骤 3 在默认「全部」模式下搜索「缓存雪崩」
      await page.getByRole("tab", { name: "快速接入", exact: true }).click();
      await page.getByTestId("mcp-preview-query-input").fill("缓存雪崩");
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes("/api/mcp/preview-memory") && res.request().method() === "POST",
        ),
        page.getByTestId("btn-mcp-preview-search").click(),
      ]);

      const memoryList = page.getByTestId("mcp-memory-result-list");
      await expect(memoryList).toBeVisible();
      const firstMemoryCard = memoryList.locator('[data-testid^="mcp-memory-item-"]').first();
      await expect(firstMemoryCard).toBeVisible();
      await expect(firstMemoryCard).toContainText("工程复盘/redis-cache.md");
      await expect(firstMemoryCard).toContainText(/(?:第\s*\d+(?:–\d+)?\s*行|L\d+(?:[-–]\d+)?)/);
      await expect(memoryList).not.toContainText("私人日记");
      await expect(memoryList).not.toContainText("SecretDiaryToken999");

      // 3 步状态条全部完成
      await expect(page.getByTestId("mcp-3step-item-1")).toHaveAttribute("data-step-done", "true");
      await expect(page.getByTestId("mcp-3step-item-2")).toHaveAttribute("data-step-done", "true");
      await expect(page.getByTestId("mcp-3step-item-3")).toHaveAttribute("data-step-done", "true");
    } finally {
      await stack.stop();
    }
  });

  test("本机 Ollama 回环探测、对话模型优先排序、一键填入保存与 1024px 零横向溢出", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);

    const mockOllama = await startMockOllamaServer();
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      extraEnv: {
        CHEESES_LOCAL_OLLAMA_PORT: String(mockOllama.port),
        CHEESES_LOCAL_LMSTUDIO_PORT: "0",
      },
    });

    try {
      await page.goto(`${stack.webBaseUrl}/#/settings/models`, { waitUntil: "networkidle" });
      const probeCard = page.getByTestId("local-model-probe-card");
      await expect(probeCard).toBeVisible();

      const chatFillBtn = page.getByTestId("btn-fill-local-model-chat-qwen2.5:7b");
      const embedFillBtn = page.getByTestId("btn-fill-local-model-embedding-bge-m3:latest");
      await expect(chatFillBtn).toBeVisible();
      await expect(embedFillBtn).toBeVisible();
      await expect(probeCard).toContainText("对话模型");
      await expect(probeCard).toContainText("向量模型");
      await expect(probeCard).toContainText("推荐");

      // 断言「对话模型」排在「向量模型」之前
      const cardText = await probeCard.innerText();
      expect(cardText.indexOf("qwen2.5:7b")).toBeLessThan(cardText.indexOf("bge-m3:latest"));

      // 点击 bge-m3:latest 一键填入，断言下方表单自动回填且保存按钮启用
      const saveEmbedBtn = page.getByTestId("btn-save-embedding-model");
      await expect(saveEmbedBtn).toBeDisabled();
      await embedFillBtn.click();

      await expect(page.getByTestId("embedding-model-base-url")).toHaveValue(
        `http://127.0.0.1:${mockOllama.port}/v1`,
      );
      await expect(page.getByTestId("embedding-model-name")).toHaveValue("bge-m3:latest");
      await expect(saveEmbedBtn).toBeEnabled();

      await saveEmbedBtn.click();
      await expect(appToast(page)).toContainText("已保存");

      // 1024x768 视口下核验 #/settings/mcp 与 #/settings/models 零横向溢出
      await page.mouse.move(0, 0);
      await page.setViewportSize({ width: 1024, height: 768 });
      await page.reload({ waitUntil: "networkidle" });
      await expect(page.getByTestId("local-model-probe-card")).toBeVisible();
      await expect(page.locator(".ant-tooltip")).toHaveCount(0);
      await assertNoHorizontalOverflow(page, "1024x768 #/settings/models");

      await page.goto(`${stack.webBaseUrl}/#/settings/mcp`, { waitUntil: "networkidle" });
      await expect(page.getByTestId("mcp-3step-guide")).toBeVisible();
      await assertNoHorizontalOverflow(page, "1024x768 #/settings/mcp");
    } finally {
      await stack.stop();
      await mockOllama.stop();
    }
  });
});
