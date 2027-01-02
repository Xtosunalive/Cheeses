import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { API_PATHS, DEFAULT_DOMAIN_ID, SPEC_VERSION } from "../../packages/shared/src/index.js";
import {
  type IsolatedFullStackHandle,
  expect,
  navigateToView,
  startIsolatedFullStack,
  summaryInput,
  test,
} from "./browser-helpers.js";
import { type IsolatedVault, createIsolatedVault, writeTextFile } from "./fixtures.js";

function buildCertifiedConceptMarkdown(
  id: string,
  name: string,
  summary: string,
  point: string,
): string {
  return [
    "---",
    `spec_version: "${SPEC_VERSION}"`,
    `id: "${id}"`,
    "domain_ids:",
    `  - "${DEFAULT_DOMAIN_ID}"`,
    `name: "${name}"`,
    "aliases: []",
    `summary: "${summary}"`,
    "tags:",
    '  - "E2E"',
    'certification: "certified"',
    "ontology_version: 1",
    "properties: {}",
    "evidence: []",
    "---",
    "",
    `# ${name}`,
    "",
    "## 要点",
    `- ${point}`,
    "",
  ].join("\n");
}

test.describe("v3.4 本机单活切库浏览器 E2E (AC-3 / AC-4 / AC-5)", () => {
  let stack: IsolatedFullStackHandle | undefined;
  let vaultB: IsolatedVault | undefined;
  let registryDir: string | undefined;

  test.beforeAll(async () => {
    registryDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-pw-reg-"));
    const registryPath = path.join(registryDir, "libraries.json");

    vaultB = createIsolatedVault({ seedInitialConcept: false, seedSampleNotes: false });
    writeTextFile(
      vaultB.dir,
      "concepts/ConceptBetaVaultB.md",
      buildCertifiedConceptMarkdown(
        "c0000002-0000-4000-8000-000000000002",
        "ConceptBetaVaultB",
        "仅属于库 B 的概念 TokenBetaUniqueB。",
        "库 B 专属要点",
      ),
    );
    writeTextFile(vaultB.dir, "notes/beta-note.md", "# Beta Note\n\nTokenBetaUniqueB。\n");

    stack = await startIsolatedFullStack({
      seedInitialConcept: false,
      seedSampleNotes: false,
      extraEnv: { CHEESES_LIBRARY_REGISTRY_PATH: registryPath },
      prepareVault: (vaultADir) => {
        writeTextFile(
          vaultADir,
          "concepts/ConceptAlphaVaultA.md",
          buildCertifiedConceptMarkdown(
            "c0000001-0000-4000-8000-000000000001",
            "ConceptAlphaVaultA",
            "仅属于库 A 的概念 TokenAlphaUniqueA。",
            "库 A 专属要点",
          ),
        );
        writeTextFile(vaultADir, "notes/alpha-note.md", "# Alpha Note\n\nTokenAlphaUniqueA。\n");
      },
    });
  });

  test.afterAll(async () => {
    if (stack) await stack.stop();
    if (vaultB) vaultB.cleanup();
    if (registryDir) fs.rmSync(registryDir, { recursive: true, force: true });
  });

  test("AC-3/4/5: 登记并切库隔离、晚到响应不串库、未保存编辑守卫、浅深主题无报错", async ({
    page,
  }) => {
    if (!stack || !vaultB) throw new Error("Stack not ready");

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      const text = msg.text();
      if (
        !text.startsWith("Warning: [antd:") &&
        !text.includes("flushSync was called from inside a lifecycle method")
      ) {
        consoleErrors.push(text);
      }
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    await page.goto(`${stack.webBaseUrl}#/glossary`, { waitUntil: "networkidle" });
    await expect(page.getByText("ConceptAlphaVaultA").first()).toBeVisible();

    // AC-3: 打开切库器 -> 管理知识库 -> 登记 Vault B
    await page.getByTestId("library-switcher-trigger").click();
    await page.getByTestId("open-manage-libraries").click();
    await expect(page.getByRole("dialog", { name: "管理知识库" })).toBeVisible();

    await page.getByTestId("input-library-root-path").fill(vaultB.realDir);
    await page.getByTestId("input-library-display-name").fill("Vault B");

    const [regRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes(API_PATHS.LIBRARIES) && res.request().method() === "POST",
      ),
      page.getByTestId("btn-register-library").click(),
    ]);
    expect(regRes.status()).toBe(201);
    const regJson = (await regRes.json()) as { library: { id: string }; active_library_id: string };
    const libBId = regJson.library.id;
    const libAId = regJson.active_library_id;

    // 关闭管理弹窗后，制造一次库 A 的在途概念请求，再切到库 B 验证晚到响应不串库
    await page.keyboard.press("Escape");
    await navigateToView(page, "图谱");

    let releaseStaleConcepts: (() => void) | undefined;
    let staleRequestInFlight!: () => void;
    const staleInFlightPromise = new Promise<void>((resolve) => {
      staleRequestInFlight = resolve;
    });
    await page.route(`**${API_PATHS.CONCEPTS}*`, async (route) => {
      if (route.request().method() === "GET") {
        const response = await route.fetch();
        const body = await response.text();
        if (body.includes("ConceptAlphaVaultA") && !releaseStaleConcepts) {
          const gate = new Promise<void>((resolve) => {
            releaseStaleConcepts = resolve;
          });
          staleRequestInFlight();
          await gate;
          await route.fulfill({ response, body });
          return;
        }
        await route.fulfill({ response, body });
        return;
      }
      await route.continue();
    });

    await navigateToView(page, "概念库");
    await staleInFlightPromise;

    await page.getByTestId("library-switcher-trigger").click();
    await page.getByTestId(`library-option-${libBId}`).click();
    await expect(page).toHaveURL(/#\/search$/, { timeout: 15_000 });
    await navigateToView(page, "概念库");
    await expect(page.getByText("ConceptBetaVaultB").first()).toBeVisible({ timeout: 15_000 });

    // 释放旧库晚到响应，确认界面仍只展示库 B，不被库 A 污染
    releaseStaleConcepts?.();
    await page.waitForTimeout(300);
    await page.unroute(`**${API_PATHS.CONCEPTS}*`);
    await expect(page.getByText("ConceptBetaVaultB").first()).toBeVisible();
    await expect(page.getByText("ConceptAlphaVaultA")).toHaveCount(0);

    // 验证全局搜索 (⌘K) 仅命中库 B
    await page.getByTestId("global-search-trigger").click();
    const searchInput = page.getByPlaceholder(/搜索/).first();
    await expect(searchInput).toBeVisible();
    await searchInput.fill("TokenBetaUniqueB");
    await expect(page.getByText("ConceptBetaVaultB").first()).toBeVisible();
    await searchInput.fill("TokenAlphaUniqueA");
    await expect(page.getByText("ConceptAlphaVaultA")).toHaveCount(0);
    await page.keyboard.press("Escape");

    // 验证图谱仅含库 B 节点
    await navigateToView(page, "图谱");
    await expect(page.getByText("ConceptBetaVaultB").first()).toBeVisible();
    await expect(page.getByText("ConceptAlphaVaultA")).toHaveCount(0);

    // AC-4: 回到概念库，进入 ConceptBetaVaultB 编辑态并修改简介使其变脏
    await navigateToView(page, "概念库");
    await page.getByText("ConceptBetaVaultB").first().click();
    await expect(page.getByTestId("btn-edit-concept")).toBeVisible();
    await page.getByTestId("btn-edit-concept").click();
    const summaryField = summaryInput(page);
    await summaryField.fill("未保存的本地编辑内容-DRAFT-B");

    // 尝试切回 Vault A -> 弹出未保存确认框；点击取消保留在库 B 与编辑内容
    await page.getByTestId("library-switcher-trigger").click();
    await page.getByTestId(`library-option-${libAId}`).click();
    await expect(page.getByRole("button", { name: "留在本页继续编辑" })).toBeVisible();
    await page.getByRole("button", { name: "留在本页继续编辑" }).click();
    await expect(summaryField).toHaveValue("未保存的本地编辑内容-DRAFT-B");

    // 再次尝试切回 Vault A -> 确认放弃修改并切换回库 A
    await page.getByTestId("library-switcher-trigger").click();
    await page.getByTestId(`library-option-${libAId}`).click();
    await expect(page.getByRole("button", { name: "放弃修改并离开" })).toBeVisible();
    await page.getByRole("button", { name: "放弃修改并离开" }).click();
    await expect(page).toHaveURL(/#\/search$/, { timeout: 15_000 });
    await navigateToView(page, "概念库");
    await expect(page.getByText("ConceptAlphaVaultA").first()).toBeVisible({ timeout: 15_000 });

    // AC-5: 浅/深主题切换后检查切库下拉与管理弹窗均正常渲染且无报错
    await page.getByTestId("action-toggle-theme").click();
    await page.getByTestId("library-switcher-trigger").click();
    await page.getByTestId("open-manage-libraries").click();
    await expect(page.getByRole("dialog", { name: "管理知识库" })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByTestId("action-toggle-theme").click();
    await page.getByTestId("library-switcher-trigger").click();
    await page.getByTestId("open-manage-libraries").click();
    await expect(page.getByRole("dialog", { name: "管理知识库" })).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("P0: 多标签页切库后，旧标签页未保存表单点击保存被 409 拦截且不写入新库", async ({
    browser,
  }) => {
    if (!stack || !vaultB) throw new Error("Stack not ready");

    const context = await browser.newContext();
    const page1 = await context.newPage();
    const page2 = await context.newPage();

    try {
      await page1.goto(`${stack.webBaseUrl}#/glossary`, { waitUntil: "networkidle" });
      await page2.goto(`${stack.webBaseUrl}#/glossary`, { waitUntil: "networkidle" });
      await expect(page1.getByText("ConceptAlphaVaultA").first()).toBeVisible();

      // Tab 1 进入 ConceptAlphaVaultA 编辑态并修改简介（尚未保存）
      await page1.getByText("ConceptAlphaVaultA").first().click();
      await page1.getByTestId("btn-edit-concept").click();
      const summaryField = summaryInput(page1);
      await summaryField.fill("跨标签页并发测试草稿-MUST-NOT-WRITE-B");

      // Tab 2 切换到 Vault B（Vault B 已在首个用例中登记）
      await page2.getByTestId("library-switcher-trigger").click();
      await page2.getByText("Vault B").first().click();
      await expect(page2).toHaveURL(/#\/search$/, { timeout: 15_000 });
      await navigateToView(page2, "概念库");
      await expect(page2.getByText("ConceptBetaVaultB").first()).toBeVisible({ timeout: 15_000 });

      // 回到 Tab 1 点击保存：应被服务端 409 ACTIVE_LIBRARY_CHANGED 拦截，且表单草稿保留
      const [saveRes] = await Promise.all([
        page1.waitForResponse(
          (res) => res.url().includes(API_PATHS.CONCEPTS) && res.request().method() === "PATCH",
        ),
        page1.getByTestId("btn-save-concept").click(),
      ]);
      expect(saveRes.status()).toBe(409);
      await expect(page1.getByText(/当前服务已切换至其他知识库/).first()).toBeVisible();
      await expect(summaryField).toHaveValue("跨标签页并发测试草稿-MUST-NOT-WRITE-B");

      // 确认 Vault B 未被误写
      const conceptsInB = await page2.request.get(`${stack.apiBaseUrl}${API_PATHS.CONCEPTS}`);
      expect(conceptsInB.status()).toBe(200);
      const conceptsText = await conceptsInB.text();
      expect(conceptsText).not.toContain("跨标签页并发测试草稿-MUST-NOT-WRITE-B");
    } finally {
      await context.close();
    }
  });
});
