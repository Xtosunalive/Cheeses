import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { API_PATHS } from "../../packages/shared/src/index.js";
import { appToast, expect, navigateToView, test } from "./browser-helpers.js";
import {
  type IsolatedFullStackHandle,
  scanLibraryViaApi,
  startIsolatedFullStack,
  writeTextFile,
} from "./fixtures.js";

function sha256File(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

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

test.describe("v3.16 W2 单机版收口、搜索首页、划段存为概念与无双链空态 E2E", () => {
  test("单机干净外壳、搜索首页、黑名单脱敏、划段存为概念与零 .md 改写", async ({ page }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);

    const noteFiles = [
      {
        relPath: "notes/retry-policy.md",
        content:
          "# 指数退避重试策略\n\n当上游服务返回 503 时，客户端采用指数退避并附带随机抖动（jitter）进行重试，避免雪崩。\n",
      },
      {
        relPath: "notes/circuit-breaker.md",
        content:
          "# 熔断器状态机\n\n熔断器在连续失败率超过阈值时从闭合切换为断开，经过冷却窗口后进入半开试探恢复。\n",
      },
      {
        relPath: "notes/idempotency-key.md",
        content:
          "# 幂等键校验\n\n写请求携带全局唯一幂等键，服务端在缓存窗口内重复收到相同请求时直接返回首次处理结果。\n",
      },
      {
        relPath: "secret/hidden.md",
        content: "# SecretVaultHiddenToken9988\n\n绝密内容SecretTopOnly9988不应出现在搜索建议。\n",
      },
    ] as const;

    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      prepareVault: (vaultDir) => {
        for (const f of noteFiles) {
          writeTextFile(vaultDir, f.relPath, f.content);
        }
      },
    });

    try {
      const hashBefore = new Map<string, string>();
      for (const f of noteFiles) {
        hashBefore.set(f.relPath, sha256File(path.join(stack.vault.dir, f.relPath)));
      }

      // 将 secret 目录加入黑名单并触发校准重扫
      const ignoreRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.SETTINGS_IGNORE_PATHS}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ source_root: "default", path_prefix: "secret" }),
      });
      expect(ignoreRes.ok).toBe(true);
      await scanLibraryViaApi(stack.apiBaseUrl);

      // 1. 打开 #/search：单机版无团队治理徽章
      await page.goto(`${stack.webBaseUrl}/#/search`, { waitUntil: "networkidle" });
      await expect(page.getByTestId("top-governance-badge")).toHaveCount(0);

      // 2. 进 #/settings：恰 5 个设置项，无「账号与组织」，直接访问 #/settings/org 重定向至 #/settings/models
      await page.goto(`${stack.webBaseUrl}/#/settings`, { waitUntil: "networkidle" });
      const menu = page.getByTestId("settings-menu");
      await expect(menu).toBeVisible();
      await expect(menu.locator('[data-testid^="settings-menu-"]')).toHaveText([
        "模型与索引",
        "隐私保护",
        "AI 助手（MCP）",
        "备份与恢复",
        "运行日志",
      ]);
      await expect(page.getByTestId("settings-menu-org")).toHaveCount(0);

      await page.goto(`${stack.webBaseUrl}/#/settings/org`, { waitUntil: "networkidle" });
      await expect(page).toHaveURL(/#\/settings\/models$/);

      // 3. 点击品牌 Logo 回到 #/search：校验搜索首页状态条、示例词（不泄 secret）与双引导卡
      await page.getByTestId("brand-home").click();
      await expect(page).toHaveURL(/#\/search$/);
      await expect(page.getByTestId("search-home-status-bar")).toBeVisible();
      await expect(page.getByTestId("search-home-status-bar")).toContainText("已索引 3 篇笔记");

      const sampleTermsSection = page.getByTestId("search-home-sample-terms");
      await expect(sampleTermsSection).toBeVisible();
      const termButtons = sampleTermsSection.locator('button[data-testid^="sample-term-"]');
      const termCount = await termButtons.count();
      expect(termCount).toBeGreaterThanOrEqual(2);
      expect(termCount).toBeLessThanOrEqual(3);
      const sampleText = await sampleTermsSection.innerText();
      expect(sampleText).not.toContain("secret");
      expect(sampleText).not.toContain("SecretVaultHiddenToken9988");

      await expect(page.getByTestId("search-home-mcp-card")).toBeVisible();
      await expect(page.getByTestId("search-home-ai-guide-card")).toBeVisible();

      // 4. 点击一个示例词 → 展示段落结果 → 点击「存为概念」→ 校验弹窗、摘要预填与折叠选填
      await termButtons.first().click();
      const captureBtn = page.locator('[data-testid^="btn-capture-concept-"]').first();
      await expect(captureBtn).toBeVisible({ timeout: 15_000 });
      await captureBtn.click();

      const dialog = page.getByTestId("create-concept-dialog");
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId("create-concept-evidence-preview")).toBeVisible();
      const summaryVal = await dialog.getByTestId("create-concept-summary-input").inputValue();
      expect(summaryVal.trim().length).toBeGreaterThan(0);

      // 「更多选项（选填）」默认折叠
      const optionalHeader = dialog.locator(".ant-collapse-header").filter({
        hasText: "更多选项（选填）",
      });
      await expect(optionalHeader).toBeVisible();
      await expect(optionalHeader).toHaveAttribute("aria-expanded", "false");

      // 填写概念名称并点击「确认保存」
      const createdConceptName = "我的第一条摘录概念";
      await dialog.getByTestId("create-concept-name-input").fill(createdConceptName);
      const submitBtn = dialog.getByTestId("btn-submit-create-concept");
      await expect(submitBtn).toContainText("确认保存");
      await submitBtn.click();

      await expect(dialog).toHaveCount(0);
      await expect(appToast(page)).toBeVisible();

      // 5. 在概念库打开刚创建的概念，校验无陈旧变更圆点，且全部原始 .md 文件 SHA-256 零改写
      await navigateToView(page, "概念库");
      await expect(page.getByTestId("concept-outdated-count")).toHaveCount(0);
      await page.getByText(createdConceptName, { exact: true }).first().click();
      await expect(page.getByTestId("certified-concept-detail")).toBeVisible();
      await expect(page.getByTestId("evidence-drift-diff-box")).toHaveCount(0);

      for (const f of noteFiles) {
        const afterHash = sha256File(path.join(stack.vault.dir, f.relPath));
        expect(afterHash, `原始笔记 ${f.relPath} 不得被改写`).toBe(hashBefore.get(f.relPath));
      }
    } finally {
      await stack.stop();
    }
  });

  test("无双链概念库/图谱空态、示例库往返、无模型批量确认与 1024px 零横向溢出", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);

    // Part A: 纯 Markdown 无双链、0 概念库 -> 概念库/图谱空态 + 查看示例笔记往返
    const plainStack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      prepareVault: (vaultDir) => {
        writeTextFile(
          vaultDir,
          "plain-architecture.md",
          "# 极简架构笔记\n\n纯文本记录服务拆分原则与接口边界，不包含任何双链。\n",
        );
      },
    });

    try {
      await page.goto(`${plainStack.webBaseUrl}/#/glossary`, { waitUntil: "networkidle" });
      const conceptEmpty = page.getByTestId("concept-empty-vacant");
      await expect(conceptEmpty).toBeVisible();
      await expect(conceptEmpty).toContainText("暂无概念卡片");
      await expect(page.getByTestId("btn-empty-go-search")).toBeVisible();
      await expect(page.getByTestId("btn-empty-try-demo")).toBeVisible();

      await page.goto(`${plainStack.webBaseUrl}/#/graph`, { waitUntil: "networkidle" });
      const graphEmpty = page.getByTestId("graph-empty-state");
      await expect(graphEmpty).toBeVisible();
      await expect(graphEmpty).toContainText("暂无概念关系图谱");
      await expect(page.getByTestId("btn-graph-empty-go-search")).toBeVisible();
      await expect(page.getByTestId("btn-graph-empty-try-demo")).toBeVisible();

      // 点击「查看示例笔记」切入只读示例库，落 #/search 且展示横幅；用户目录笔记未被修改
      await page.getByTestId("btn-graph-empty-try-demo").click();
      await expect(page).toHaveURL(/#\/search$/, { timeout: 15_000 });
      await expect(page.getByTestId("demo-library-banner")).toBeVisible();
      expect(
        fs.readFileSync(path.join(plainStack.vault.dir, "plain-architecture.md"), "utf8"),
      ).toContain("极简架构笔记");
    } finally {
      await plainStack.stop();
    }

    // Part B: 含 [[并发回源合并]] 双链、无 AI 模型 -> 待我处理可直接勾选并批量确认 + 1024px 零溢出
    const wikilinkStack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      prepareVault: (vaultDir) => {
        writeTextFile(
          vaultDir,
          "caching/singleflight.md",
          "# 缓存击穿防护\n\n高并发场景下通过 [[并发回源合并]] 把同一缓存键的回源请求合并为单次下游查询。\n",
        );
      },
    });

    try {
      await page.goto(`${wikilinkStack.webBaseUrl}/#/glossary?pending=1`, {
        waitUntil: "networkidle",
      });
      const triage = page.getByTestId("pending-triage-view");
      await expect(triage).toBeVisible();
      await expect(triage.locator('[data-concept-name="并发回源合并"]')).toBeVisible();

      // 无 AI 模型时仍可直接勾选并批量确认；单机版隐藏「出处摘录将对团队可见」
      const selectAll = triage.getByTestId("pending-group-select-all").first();
      await expect(selectAll).toBeEnabled();
      await selectAll.click();

      await expect(triage.getByTestId("batch-confirm-excerpt-notice")).toHaveCount(0);
      const batchConfirmBtn = triage.getByTestId("btn-batch-confirm-concepts");
      await expect(batchConfirmBtn).toBeVisible();

      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(API_PATHS.CONCEPTS_BATCH_CONFIRM) &&
            res.request().method() === "POST",
        ),
        batchConfirmBtn.click(),
      ]);

      await expect(appToast(page)).toBeVisible();

      // 1024px 窄屏在 #/search 与 #/glossary 下均无横向溢出
      await page.setViewportSize({ width: 1024, height: 720 });
      await page.goto(`${wikilinkStack.webBaseUrl}/#/search`, { waitUntil: "networkidle" });
      await assertNoHorizontalOverflow(page, "W2 搜索首页 1024x720");

      await page.goto(`${wikilinkStack.webBaseUrl}/#/glossary`, { waitUntil: "networkidle" });
      await expect(page.getByText("并发回源合并", { exact: true }).first()).toBeVisible();
      await assertNoHorizontalOverflow(page, "W2 概念库 1024x720");
    } finally {
      await wikilinkStack.stop();
    }
  });
});
