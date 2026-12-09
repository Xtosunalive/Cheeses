import fs from "node:fs";
import path from "node:path";
import { type Page, expect, test } from "@playwright/test";
import {
  API_PATHS,
  AliasGlossaryResponseSchema,
  AliasGlossaryWriteResponseSchema,
  AuthSessionResponseSchema,
  ConceptGroupSummariesResponseSchema,
  ConceptTypesWriteResponseSchema,
  ConceptWriteResponseSchema,
  CreateRelationResponseSchema,
  DEFAULT_DOMAIN_DESCRIPTION,
  DEFAULT_DOMAIN_ID,
  DEFAULT_DOMAIN_NAME,
  DEFAULT_RELATION_TYPE_DEFS,
  DedupeScanResponseSchema,
  DocumentsTreeResponseSchema,
  FarClusterHintsResponseSchema,
  ListOrgUsersResponseSchema,
  OrgSyncResponseSchema,
  RelationSuggestionsResponseSchema,
  SPEC_VERSION,
  ScanLibraryResponseSchema,
} from "../../packages/shared/src/index.js";
import {
  ApiClient,
  type FileSnapshot,
  buildAuthModeExtraEnv,
  snapshotVaultFiles,
} from "./api-e2e-context.js";
import { navigateToView } from "./browser-helpers.js";
import { type IsolatedFullStackHandle, startIsolatedFullStack, writeTextFile } from "./fixtures.js";

/**
 * v3.1 M25 端到端全栈隔离回归·真浏览器分卷（`剧本 27`，ADR-104 / VAL-15 / VAL-17）。
 * 与本目录 `m25-alias-glossary-assist-insights.api.spec.ts`（`剧本 26` API & 真身分卷）
 * 互为分卷；本卷覆盖：
 * 1. 别名词典抽屉（验 1 人工核验面）：Owner 增/改/删闭环（含删除 Popconfirm）；
 *    非 Owner（Contributor）只读——维护控件不可见、行只读可见；
 * 2. 建图建议抽屉（验 2 人工核验面）：建议卡「段落相邻」块渲染 `L{n}` 行号下钻与摘录；
 *    「影响预览」弹窗展示跳数分组与重指清单，取消后重开重新拉取且全程 0 写调用；
 *    去重抽屉对合并前沿的影响预览入口；
 * 3. 概念库「类型 / 生命周期」分组维度切换与组级汇总计数（服务端 concept-group-summaries
 *    真值渲染；既有状态 Tab 仍在）；
 * 4. 图谱（验 4 人工核验面）：连通分量筛选高亮（非成员降透明 data-dimmed）与远簇提示
 *    只读列表（文案不含「建议」/「应连接」类词、点击仅画布高亮、零新增边渲染）；
 * 5. 双主题实拍（`M25_CAPTURE_SCREENSHOTS=1`，浅/深各一张，落盘
 *    `docs/reviews/v3.1-m25-assist-insights-preview/`，镜像 M24 capture 机制）。
 * 4 主视图视觉基线零变化由既有 `visual-baseline.spec.ts`（本卷不改）在全量双跑中复核（B 阶段）。
 */

const WINDOW_NOTE_REL_PATH = "notes/m25-window.md";

function assertSnapshotsUnchanged(
  vaultDir: string,
  before: ReadonlyMap<string, FileSnapshot>,
  context: string,
): void {
  for (const [relPath, snap] of before) {
    const absPath = path.join(vaultDir, relPath);
    const current = fs.readFileSync(absPath);
    expect(Buffer.compare(current, snap.bytes), `${context}: ${relPath} 必须逐字节保持不变`).toBe(
      0,
    );
  }
}

/** 构造无 `concept_types` 与无 `alias_glossary` 的旧版合法 `ontology/ontology.yaml`。 */
function buildLegacyOntologyYamlWithoutM25Blocks(): string {
  const relationTypesYaml = DEFAULT_RELATION_TYPE_DEFS.map(
    (def) =>
      `  - key: ${def.key}\n    display_name: ${def.display_name}\n    acyclic: ${String(def.acyclic)}\n    ai_candidate: ${String(def.ai_candidate)}`,
  ).join("\n");

  return [
    `spec_version: "${SPEC_VERSION}"`,
    "ontology_version: 1",
    "domains:",
    `  - id: "${DEFAULT_DOMAIN_ID}"`,
    `    name: "${DEFAULT_DOMAIN_NAME}"`,
    `    description: "${DEFAULT_DOMAIN_DESCRIPTION}"`,
    '    color: "sky"',
    "    match_tags: []",
    "    linked_doc_ids: []",
    "    linked_dir_prefixes: []",
    "rules: []",
    "tags: []",
    "source_roots: []",
    "ignore_paths: []",
    "relation_types:",
    relationTypesYaml,
    "",
  ].join("\n");
}

/** 构造带 `lifecycle: "retired"` 的旧库已退役概念页（生命周期分组维度核验）。 */
function buildRetiredConceptMarkdown(): string {
  return [
    "---",
    `spec_version: "${SPEC_VERSION}"`,
    'id: "c0000025-0000-4000-8000-000000000001"',
    "domain_ids:",
    `  - "${DEFAULT_DOMAIN_ID}"`,
    'name: "退役归档概念"',
    "aliases: []",
    'summary: "已退役生命周期的旧概念，仅参与生命周期分组汇总核验。"',
    "tags: []",
    'certification: "certified"',
    'lifecycle: "retired"',
    "ontology_version: 1",
    "properties: {}",
    "evidence: []",
    "---",
    "",
    "# 退役归档概念",
    "",
    "## 说明与思考",
    "该概念已退役，不进入活跃集派生，仅保留在分组汇总里。",
    "",
  ].join("\n");
}

async function waitForOverlaysSettled(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            document.querySelectorAll(
              '.ant-drawer-enter, .ant-drawer-appear, .ant-zoom-enter, .ant-zoom-appear, .ant-fade-enter, .ant-fade-appear, [class*="-enter-active"], [class*="-appear-active"], [class*="-leave-active"]',
            ).length,
        ),
      { timeout: 5_000 },
    )
    .toBe(0);
}

async function ensureDarkTheme(page: Page): Promise<void> {
  for (let i = 0; i < 3; i += 1) {
    const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
    if (isDark) break;
    await page.getByTestId("action-toggle-theme").click();
  }
  await expect
    .poll(() => page.evaluate(() => document.documentElement.classList.contains("dark")), {
      timeout: 5_000,
    })
    .toBe(true);
}

async function captureShot(
  page: Page,
  captureDir: string | null,
  name: string,
  themeLabel: "light" | "dark",
): Promise<void> {
  if (!captureDir) return;
  await waitForOverlaysSettled(page);
  await page.screenshot({
    path: path.join(captureDir, `m25-${name}-${themeLabel}.png`),
    animations: "disabled",
  });
}

async function captureDrawerShot(
  page: Page,
  captureDir: string | null,
  name: string,
  themeLabel: "light" | "dark",
): Promise<void> {
  if (!captureDir) return;
  // 实拍前硬断言抽屉处于打开态并等稳定帧（防止截图抢在渲染帧前，镜像 M24 手法）
  await expect(page.locator(".ant-drawer-open")).toHaveCount(1);
  await page.waitForTimeout(300);
  await captureShot(page, captureDir, name, themeLabel);
}

async function closeTopDrawer(page: Page): Promise<void> {
  await page.locator(".ant-drawer-close:visible").last().click();
}

async function loginViaUi(
  page: Page,
  baseUrl: string,
  username: string,
  password: string,
): Promise<void> {
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  const loginCard = page.getByTestId("auth-login-card");
  if (await loginCard.isVisible()) {
    await page.getByTestId("login-username-input").fill(username);
    await page.getByTestId("login-password-input").fill(password);
    await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes(API_PATHS.AUTH_LOGIN) && res.request().method() === "POST",
      ),
      page.getByTestId("btn-login-submit").click(),
    ]);
    await expect(loginCard).toBeHidden();
  }
}

// =============================================================================
// 剧本 27①：别名词典抽屉 Owner 增删改闭环 + 分组维度切换与组级汇总（含双主题实拍）
// =============================================================================

test.describe("v3.1 M25 剧本 27①（真浏览器）：别名词典抽屉管理与类型/生命周期分组维度", () => {
  let stack: IsolatedFullStackHandle | undefined;

  test.afterEach(async () => {
    await stack?.stop();
    stack = undefined;
  });

  test("Owner 词典抽屉增改删闭环、分组维度切换组级汇总计数与浅/深双主题实拍", async ({ page }) => {
    test.setTimeout(120_000);
    const captureDir =
      process.env.M25_CAPTURE_SCREENSHOTS === "1"
        ? path.resolve(process.cwd(), "docs/reviews/v3.1-m25-assist-insights-preview")
        : null;
    if (captureDir) {
      fs.mkdirSync(captureDir, { recursive: true });
    }

    stack = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      prepareVault: (vaultDir) => {
        writeTextFile(
          vaultDir,
          "ontology/ontology.yaml",
          buildLegacyOntologyYamlWithoutM25Blocks(),
        );
        writeTextFile(vaultDir, "concepts/retired-archived.md", buildRetiredConceptMarkdown());
        writeTextFile(
          vaultDir,
          WINDOW_NOTE_REL_PATH,
          [
            "# 平台集成备忘",
            "",
            "消息链路里 中台网关 与 事件总线 同段出现，承担协议转换与异步分发职责。",
            "事件总线由下游消费者分别接入告警与归档通道。",
            "",
          ].join("\n"),
        );
      },
    });

    const api = new ApiClient(stack.apiBaseUrl, stack.vault);
    await api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});
    const windowDoc = (
      await api.expectSuccess("GET", API_PATHS.DOCUMENTS_TREE, DocumentsTreeResponseSchema)
    ).items.find((d) => d.relative_path === WINDOW_NOTE_REL_PATH);
    expect(windowDoc).toBeDefined();

    await api.expectSuccess(
      "POST",
      API_PATHS.ONTOLOGY_CONCEPT_TYPES,
      ConceptTypesWriteResponseSchema,
      { key: "tool", label: "工具", description: "分组维度验证类型", suggested_property_keys: [] },
      [200],
    );
    const typedCreated = await api.expectSuccess(
      "POST",
      API_PATHS.CONCEPTS,
      ConceptWriteResponseSchema,
      {
        name: "类型化标杆概念",
        type: "tool",
        summary: "带可选类型的分组维度标杆概念。",
        key_points: ["类型分组标杆要点"],
        ...(windowDoc
          ? {
              evidence: [
                {
                  document_id: windowDoc.id,
                  relative_path: windowDoc.relative_path,
                  content_hash: windowDoc.content_hash,
                  locator: "L3",
                  excerpt: "消息链路里 中台网关 与 事件总线 同段出现，承担协议转换与异步分发职责。",
                },
              ],
            }
          : {}),
        domain_ids: [DEFAULT_DOMAIN_ID],
      },
      [200, 201],
    );
    const untypedCreated = await api.expectSuccess(
      "POST",
      API_PATHS.CONCEPTS,
      ConceptWriteResponseSchema,
      {
        name: "普通未分类概念",
        summary: "未设置类型的普通领域概念。",
        key_points: ["未分类对照要点"],
        domain_ids: [DEFAULT_DOMAIN_ID],
      },
      [200, 201],
    );
    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: typedCreated.concept.id,
      target_id: untypedCreated.concept.id,
      relation_type: "RELATED_TO",
      rationale: "分组维度对账用跨组关系（虚构）",
    });

    const summaries = await api.expectSuccess(
      "GET",
      API_PATHS.ASSIST_CONCEPT_GROUP_SUMMARIES,
      ConceptGroupSummariesResponseSchema,
    );
    const toolGroup = summaries.by_type.find((g) => g.group_key === "tool");
    const uncategorizedGroup = summaries.by_type.find((g) => g.group_key === "uncategorized");
    const activeGroup = summaries.by_lifecycle.find((g) => g.group_key === "active");
    const retiredGroup = summaries.by_lifecycle.find((g) => g.group_key === "retired");
    expect(toolGroup).toBeDefined();
    expect(uncategorizedGroup).toBeDefined();
    expect(activeGroup).toBeDefined();
    expect(retiredGroup).toBeDefined();

    await page.goto(`${stack.webBaseUrl}/#/glossary`, { waitUntil: "networkidle" });
    await navigateToView(page, "概念库");
    await expect(page.getByTestId("concepts-overview")).toBeVisible();

    // -------------------------------------------------------------------------
    // 1. 别名词典抽屉：Owner 增 / 改 / 删闭环（含删除 Popconfirm）
    // -------------------------------------------------------------------------
    const openGlossaryButton = page.getByTestId("btn-open-alias-glossary-drawer");
    await expect(openGlossaryButton).toBeVisible();
    await openGlossaryButton.click();
    const glossaryDrawer = page.getByTestId("alias-glossary-drawer");
    await expect(glossaryDrawer).toBeVisible();
    await expect(page.getByTestId("alias-glossary-empty")).toBeVisible();

    // 新增：规范词 + 别名 chip + 保存
    await page.getByTestId("btn-add-alias-glossary").click();
    const createForm = page.getByTestId("alias-glossary-create-form");
    await expect(createForm).toBeVisible();
    await page.getByTestId("alias-glossary-input-canonical").fill("中台网关");
    await page.getByTestId("alias-glossary-alias-input").fill("网关中台");
    await page.getByTestId("btn-add-alias-glossary-alias").click();
    await page.getByTestId("alias-glossary-input-description").fill("浏览器闭环验证占位");
    await page.getByTestId("btn-save-alias-glossary").click();
    const createdRow = page.locator(
      '[data-testid="alias-glossary-row"][data-canonical="中台网关"]',
    );
    await expect(createdRow).toBeVisible();
    await expect(createdRow).toContainText("中台网关");
    await expect(createdRow).toContainText("网关中台");

    // 编辑：规范词不可变，仅别名可改
    await page.getByTestId("btn-edit-alias-glossary-中台网关").click();
    await expect(page.getByTestId("alias-glossary-edit-form")).toBeVisible();
    await expect(page.getByTestId("alias-glossary-input-canonical")).toBeDisabled();
    await page.getByTestId("alias-glossary-alias-input").fill("Gateway");
    await page.getByTestId("btn-add-alias-glossary-alias").click();
    await page.getByTestId("btn-save-alias-glossary").click();
    await expect(createdRow).toContainText("Gateway");

    // 删除：必经 Popconfirm 写清后果。删除按钮的悬停 Tooltip 与 Popconfirm 同锚点叠放，
    // 会拦截「确认删除」的命中测试（m6 同款问题）——先移开指针关 Tooltip 再确认。
    await page.getByTestId("btn-delete-alias-glossary-中台网关").click();
    await page.mouse.move(360, 600);
    await page.getByRole("button", { name: "确认删除" }).click();
    await expect(createdRow).toHaveCount(0);
    await expect(page.getByTestId("alias-glossary-empty")).toBeVisible();

    const glossaryAfterCrud = await api.expectSuccess(
      "GET",
      API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
      AliasGlossaryResponseSchema,
    );
    expect(glossaryAfterCrud.items).toEqual([]);

    // -------------------------------------------------------------------------
    // 2. 分组维度切换：按概念类型（组级汇总计数 = 服务端真值）
    // -------------------------------------------------------------------------
    await closeTopDrawer(page);
    await expect(glossaryDrawer).toBeHidden();

    await page.getByTestId("concept-group-switcher").click();
    await page.getByRole("menuitem", { name: "按概念类型" }).click();
    await expect(page.getByTestId("concept-group-switcher")).toContainText("按概念类型");

    const toolCard = page.locator('[data-testid="concept-group-card"][data-group-key="tool"]');
    await expect(toolCard).toBeVisible();
    await expect(toolCard).toContainText("工具");
    await expect(toolCard.locator('[data-testid="concept-group-count"]')).toHaveText(
      String(toolGroup?.concept_count),
    );
    await expect(page.getByTestId("concept-group-summary-tool")).toContainText(
      `关系 ${toolGroup?.relation_count_total}`,
    );
    await expect(page.getByTestId("concept-group-summary-tool")).toContainText(
      `证据 ${toolGroup?.evidence_count_total}`,
    );

    const uncategorizedCard = page.locator(
      '[data-testid="concept-group-card"][data-group-key="uncategorized"]',
    );
    await expect(uncategorizedCard).toBeVisible();
    await expect(uncategorizedCard).toContainText("未分类");
    await expect(page.getByTestId("concept-group-summary-uncategorized")).toContainText(
      `关系 ${uncategorizedGroup?.relation_count_total}`,
    );

    await captureShot(page, captureDir, "group-type", "light");

    // -------------------------------------------------------------------------
    // 3. 词典抽屉浅色实拍（经 API 复登记一条以呈现内容）
    // -------------------------------------------------------------------------
    await api.expectSuccess(
      "POST",
      API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
      AliasGlossaryWriteResponseSchema,
      { canonical: "示例规范词", aliases: ["示例别名"], description: "双主题实拍占位" },
      [200],
    );
    await openGlossaryButton.click();
    await expect(glossaryDrawer).toBeVisible();
    await expect(
      page.locator('[data-testid="alias-glossary-row"][data-canonical="示例规范词"]'),
    ).toBeVisible();
    await captureDrawerShot(page, captureDir, "alias-glossary-drawer", "light");
    await closeTopDrawer(page);
    await expect(glossaryDrawer).toBeHidden();

    // -------------------------------------------------------------------------
    // 4. 深色主题实拍：分组维度 + 词典抽屉
    // -------------------------------------------------------------------------
    await ensureDarkTheme(page);
    await captureShot(page, captureDir, "group-type", "dark");
    await openGlossaryButton.click();
    await expect(
      page.locator('[data-testid="alias-glossary-row"][data-canonical="示例规范词"]'),
    ).toBeVisible();
    await captureDrawerShot(page, captureDir, "alias-glossary-drawer", "dark");
    await closeTopDrawer(page);
    await expect(glossaryDrawer).toBeHidden();

    // -------------------------------------------------------------------------
    // 5. 生命周期维度：启用中/已退役组级计数（既有状态 Tab 仍在）
    // -------------------------------------------------------------------------
    await page.getByTestId("concept-group-switcher").click();
    await page.getByRole("menuitem", { name: "按生命周期" }).click();
    await expect(page.getByTestId("concept-group-switcher")).toContainText("按生命周期");

    const activeCard = page.locator('[data-testid="concept-group-card"][data-group-key="active"]');
    await expect(activeCard).toBeVisible();
    await expect(activeCard).toContainText("启用中");
    await expect(page.getByTestId("concept-group-summary-active")).toContainText(
      `关系 ${activeGroup?.relation_count_total}`,
    );
    await expect(page.getByTestId("concept-group-summary-active")).toContainText(
      `证据 ${activeGroup?.evidence_count_total}`,
    );
    // 卡片投影已落地 `ConceptCard.lifecycle`（v3.1 合流补齐，缺省视同「启用中」）：
    // 已退役概念本地归组进「已退役」组卡并渲染退役成员，组头计数仍以服务端真值渲染。
    const retiredCardGroup = page.locator(
      '[data-testid="concept-group-card"][data-group-key="retired"]',
    );
    await expect(retiredCardGroup).toBeVisible();
    await expect(retiredCardGroup).toContainText("已退役");
    await expect(retiredCardGroup).toContainText("退役归档概念");
    await expect(retiredCardGroup.locator('[data-testid="concept-group-count"]')).toHaveText(
      String(retiredGroup?.concept_count),
    );
    await expect(page.getByTestId("concept-group-summary-retired")).toContainText(
      `关系 ${retiredGroup?.relation_count_total}`,
    );
    await expect(page.getByTestId("concept-group-summary-retired")).toContainText(
      `证据 ${retiredGroup?.evidence_count_total}`,
    );

    for (const tabTestId of [
      "concept-tab-all",
      "concept-tab-pending",
      "concept-tab-certified",
      "concept-tab-invalid",
    ]) {
      await expect(page.getByTestId(tabTestId)).toBeVisible();
    }

    // 表格视图按生命周期分节并渲染组级汇总行
    await page
      .getByTestId("concept-view-switch")
      .locator(".ant-segmented-item")
      .filter({ hasText: "表格" })
      .first()
      .click();
    await expect(page.getByTestId("concept-table-view")).toBeVisible();
    await expect(page.getByTestId("concept-table-grouped")).toBeVisible();
    const activeSection = page.getByTestId("concept-table-group-active");
    await expect(activeSection).toContainText("启用中");
    await expect(activeSection).toContainText(`概念 ${activeGroup?.concept_count}`);
    await expect(activeSection).toContainText(`关系 ${activeGroup?.relation_count_total}`);
    const retiredSection = page.getByTestId("concept-table-group-retired");
    await expect(retiredSection).toBeVisible();
    await expect(retiredSection).toContainText("已退役");
    await expect(retiredSection).toContainText(`概念 ${retiredGroup?.concept_count}`);
    await expect(retiredSection).toContainText(`关系 ${retiredGroup?.relation_count_total}`);
  });
});

// =============================================================================
// 剧本 27②：非 Owner（Contributor）词典抽屉只读——维护控件不可见
// =============================================================================

test.describe("v3.1 M25 剧本 27②（真浏览器·required 认证）：非 Owner 词典抽屉纯只读", () => {
  let stack: IsolatedFullStackHandle | undefined;

  test.afterEach(async () => {
    await stack?.stop();
    stack = undefined;
  });

  test("Contributor 打开别名词典抽屉可见行内容但增删改控件全部不可见", async ({
    page,
    browser,
  }) => {
    test.setTimeout(120_000);
    const bootstrapToken = "e2e-m25-browser-glossary-bootstrap";
    stack = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      extraEnv: buildAuthModeExtraEnv({ authMode: "required", bootstrapToken }),
      // 播种 1 篇笔记：概念库须至少 1 个概念才渲染常规工作区（空库渲染「开始构建」空态，
      // 辅助入口与 concepts-overview 不存在）
      prepareVault: (vaultDir) => {
        writeTextFile(
          vaultDir,
          "notes/m25-readonly-seed.md",
          ["# 只读核验笔记", "", "本篇让概念库在非 Owner 视角呈现常规工作区（虚构）。", ""].join(
            "\n",
          ),
        );
      },
    });

    const ownerApi = new ApiClient(stack.apiBaseUrl, stack.vault);
    await ownerApi.expectSuccess(
      "POST",
      API_PATHS.AUTH_BOOTSTRAP_OWNER,
      AuthSessionResponseSchema,
      {
        bootstrap_token: bootstrapToken,
        username: "owner",
        password: "OwnerPass123!",
        name: "主理人",
        email: "owner@example.com",
      },
      [200, 201],
      { captureSetCookie: true },
    );
    await ownerApi.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});
    await ownerApi.expectSuccess(
      "POST",
      API_PATHS.CONCEPTS,
      ConceptWriteResponseSchema,
      {
        name: "只读核验概念",
        summary: "非 Owner 词典抽屉只读核验的对照概念（虚构）。",
        key_points: ["非 Owner 视角占位要点"],
        domain_ids: [DEFAULT_DOMAIN_ID],
      },
      [200, 201],
    );
    await ownerApi.expectSuccess("POST", API_PATHS.ORG_SYNC, OrgSyncResponseSchema, {
      format: "csv",
      payload: [
        "external_ref,employee_code,name,aliases,department,role_title,email,phone,status",
        "emp-contrib,E253,Contrib,,研发组,工程师,contrib@example.com,13800138253,active",
      ].join("\n"),
    });
    const usersRes = await ownerApi.expectSuccess(
      "GET",
      API_PATHS.ORG_USERS,
      ListOrgUsersResponseSchema,
    );
    const contribUserId = usersRes.users.find((u) => u.name === "Contrib")?.user_id;
    expect(contribUserId).toBeDefined();
    if (!contribUserId) throw new Error("missing org user");
    const accountRes = await ownerApi.request("POST", API_PATHS.ORG_ACCOUNTS, {
      user_id: contribUserId,
      username: "contrib",
      password: "ContribPass123!",
      system_role: "contributor",
    });
    expect([200, 201]).toContain(accountRes.status);

    await ownerApi.expectSuccess(
      "POST",
      API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
      AliasGlossaryWriteResponseSchema,
      { canonical: "权限验证规范词", aliases: ["权限验证别名"] },
      [200],
    );

    const contribContext = await browser.newContext();
    try {
      const contribPage = await contribContext.newPage();
      await loginViaUi(contribPage, stack.webBaseUrl, "contrib", "ContribPass123!");
      await contribPage.goto(`${stack.webBaseUrl}/#/glossary`, { waitUntil: "networkidle" });
      await navigateToView(contribPage, "概念库");
      await expect(contribPage.getByTestId("concepts-overview")).toBeVisible();

      await contribPage.getByTestId("btn-open-alias-glossary-drawer").click();
      const drawer = contribPage.getByTestId("alias-glossary-drawer");
      await expect(drawer).toBeVisible();
      const glossaryRow = contribPage.locator(
        '[data-testid="alias-glossary-row"][data-canonical="权限验证规范词"]',
      );
      await expect(glossaryRow).toBeVisible();
      await expect(glossaryRow).toContainText("权限验证规范词");
      await expect(glossaryRow).toContainText("权限验证别名");

      // 非 Owner 纯只读：登记 / 编辑 / 删除控件全部不可见，操作列不存在
      await expect(contribPage.getByTestId("btn-add-alias-glossary")).toHaveCount(0);
      await expect(contribPage.getByTestId("btn-edit-alias-glossary-权限验证规范词")).toHaveCount(
        0,
      );
      await expect(contribPage.getByTestId("btn-delete-alias-glossary-权限验证规范词")).toHaveCount(
        0,
      );
      await expect(drawer.locator("th").filter({ hasText: "操作" })).toHaveCount(0);
    } finally {
      await contribContext.close();
    }
  });
});

// =============================================================================
// 剧本 27③：建图建议行号下钻、多跳影响预览取消重开零残留与去重桥接前沿入口
// =============================================================================

test.describe("v3.1 M25 剧本 27③（真浏览器）：段落相邻行号下钻与多跳影响预览弹窗", () => {
  let stack: IsolatedFullStackHandle | undefined;

  test.afterEach(async () => {
    await stack?.stop();
    stack = undefined;
  });

  test("建议卡渲染 L 行号下钻、影响预览弹窗跳数分组与取消重开重拉，全程零写调用", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const captureDir =
      process.env.M25_CAPTURE_SCREENSHOTS === "1"
        ? path.resolve(process.cwd(), "docs/reviews/v3.1-m25-assist-insights-preview")
        : null;
    if (captureDir) {
      fs.mkdirSync(captureDir, { recursive: true });
    }

    stack = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      prepareVault: (vaultDir) => {
        writeTextFile(
          vaultDir,
          "ontology/ontology.yaml",
          buildLegacyOntologyYamlWithoutM25Blocks(),
        );
        writeTextFile(
          vaultDir,
          WINDOW_NOTE_REL_PATH,
          [
            "# 平台集成备忘",
            "",
            "消息链路里 中台网关 与 事件总线 同段出现，承担协议转换与异步分发职责。",
            "事件总线由下游消费者分别接入告警与归档通道。",
            "",
          ].join("\n"),
        );
      },
    });

    const api = new ApiClient(stack.apiBaseUrl, stack.vault);
    await api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});
    const windowDoc = (
      await api.expectSuccess("GET", API_PATHS.DOCUMENTS_TREE, DocumentsTreeResponseSchema)
    ).items.find((d) => d.relative_path === WINDOW_NOTE_REL_PATH);
    expect(windowDoc).toBeDefined();

    const createConcept = async (name: string, summary: string, withWindowEvidence = false) => {
      const res = await api.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS,
        ConceptWriteResponseSchema,
        {
          name,
          summary,
          key_points: [`${name}要点占位（虚构）。`],
          ...(withWindowEvidence && windowDoc
            ? {
                evidence: [
                  {
                    document_id: windowDoc.id,
                    relative_path: windowDoc.relative_path,
                    content_hash: windowDoc.content_hash,
                    locator: name === "中台网关" ? "L3" : "L4",
                    excerpt:
                      name === "中台网关"
                        ? "消息链路里 中台网关 与 事件总线 同段出现，承担协议转换与异步分发职责。"
                        : "事件总线由下游消费者分别接入告警与归档通道。",
                  },
                ],
              }
            : {}),
          domain_ids: [DEFAULT_DOMAIN_ID],
        },
        [200, 201],
      );
      return res.concept.id;
    };

    const gatewayId = await createConcept("中台网关", "统一协议入口的网关层。", true);
    const busId = await createConcept("事件总线", "进程间异步事件分发通道。", true);
    const consumerAId = await createConcept("总线消费者甲", "事件总线告警侧消费者。");
    const consumerBId = await createConcept("总线消费者乙", "事件总线归档侧消费者。");
    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: busId,
      target_id: consumerAId,
      relation_type: "RELATED_TO",
      rationale: "事件总线接入告警消费者（虚构）",
    });
    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: busId,
      target_id: consumerBId,
      relation_type: "RELATED_TO",
      rationale: "事件总线接入归档消费者（虚构）",
    });

    await api.expectSuccess(
      "POST",
      API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
      AliasGlossaryWriteResponseSchema,
      { canonical: "消息队列", aliases: ["消息中间件", "MessageQueue"] },
      [200],
    );
    await createConcept("消息中间件", "消息队列中文族称占位。");
    await createConcept("MessageQueue", "消息队列英文写法占位。");

    const suggestions = await api.expectSuccess(
      "GET",
      API_PATHS.ASSIST_RELATION_SUGGESTIONS,
      RelationSuggestionsResponseSchema,
    );
    const windowSuggestion = suggestions.items.find(
      (item) =>
        (item.source.concept_id === gatewayId && item.target.concept_id === busId) ||
        (item.source.concept_id === busId && item.target.concept_id === gatewayId),
    );
    expect(windowSuggestion, "窗口共现建议必须存在（服务端前置核验）").toBeDefined();
    expect(windowSuggestion?.window_cooccurrence).toBeDefined();
    const windowFingerprint = windowSuggestion?.fingerprint;
    expect(windowFingerprint).toBeDefined();

    const dedupe = await api.expectSuccess(
      "GET",
      API_PATHS.ASSIST_DEDUPE,
      DedupeScanResponseSchema,
    );
    const bridged = dedupe.items.find((item) => item.match_reason === "alias_glossary");
    expect(bridged, "别名词典桥接候选必须存在（服务端前置核验）").toBeDefined();
    const bridgedFingerprint = bridged?.fingerprint;
    expect(bridgedFingerprint).toBeDefined();

    // 全程 API 调用监听：预览阶段 0 写调用 + 影响预览重开重新拉取
    const apiWriteCalls: string[] = [];
    let impactFetchCount = 0;
    page.on("request", (req) => {
      const url = new URL(req.url());
      if (url.pathname.startsWith("/api/") && req.method() !== "GET") {
        apiWriteCalls.push(`${req.method()} ${url.pathname}`);
      }
    });
    page.on("response", (res) => {
      if (res.url().includes(API_PATHS.ASSIST_RELATION_IMPACT_PREVIEW)) {
        impactFetchCount += 1;
      }
    });

    await page.goto(`${stack.webBaseUrl}/#/glossary`, { waitUntil: "networkidle" });
    await navigateToView(page, "概念库");
    await expect(page.getByTestId("concepts-overview")).toBeVisible();

    const openRelationDrawerButton = page.getByTestId("btn-open-relation-drawer");
    const suggestionDrawer = page.getByTestId("relation-suggestion-drawer");
    const impactModal = page.getByTestId("relation-impact-preview-modal");

    const verifyDrawersAndCapture = async (themeLabel: "light" | "dark") => {
      // 1. 建图建议抽屉：「段落相邻」块渲染 L 行号下钻与摘录
      await expect(openRelationDrawerButton).toBeVisible();
      await openRelationDrawerButton.click();
      await expect(suggestionDrawer).toBeVisible();
      const windowBlock = page.getByTestId(`window-cooccurrence-${windowFingerprint}`);
      await expect(windowBlock).toBeVisible();
      await expect(windowBlock).toContainText("段落相邻");
      await expect(windowBlock).toContainText("L3");
      await expect(windowBlock).toContainText("消息链路里 中台网关 与 事件总线 同段出现");
      await captureDrawerShot(page, captureDir, "relation-suggestion-window", themeLabel);

      // 2. 多跳影响预览弹窗：跳数分组 + 重指清单；取消后重开重新拉取
      const openImpact = async () => {
        const [impactResp] = await Promise.all([
          page.waitForResponse((res) =>
            res.url().includes(API_PATHS.ASSIST_RELATION_IMPACT_PREVIEW),
          ),
          page.getByTestId(`btn-impact-preview-${windowFingerprint}`).click(),
        ]);
        expect(impactResp.request().method()).toBe("GET");
        return impactResp;
      };
      await openImpact();
      await expect(impactModal).toBeVisible();
      const hopGroup1 = page.getByTestId("impact-hop-group-1");
      await expect(hopGroup1).toBeVisible();
      await expect(hopGroup1).toContainText("总线消费者甲");
      await expect(hopGroup1).toContainText("总线消费者乙");
      await expect(page.getByTestId("impact-repointed-list")).toContainText("事件总线");
      await captureShot(page, captureDir, "impact-preview", themeLabel);

      // 切换 3 跳重新拉取（max_hops=3 查询参数可观测）
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(API_PATHS.ASSIST_RELATION_IMPACT_PREVIEW) &&
            res.url().includes("max_hops=3"),
        ),
        page
          .getByTestId("impact-preview-hops-switch")
          .locator(".ant-segmented-item")
          .filter({ hasText: "3 跳" })
          .click(),
      ]);
      await expect(impactModal).toBeVisible();

      await page.getByTestId("btn-cancel-impact-preview").click();
      await expect(impactModal).toBeHidden();

      // 取消后重开：重新拉取（gcTime=0 缓存即弃）
      await openImpact();
      await expect(impactModal).toBeVisible();
      await page.getByTestId("btn-cancel-impact-preview").click();
      await expect(impactModal).toBeHidden();

      await closeTopDrawer(page);
      await expect(suggestionDrawer).toBeHidden();

      // 3. 去重抽屉：别名词典召回行 + 合并前沿影响预览入口
      await page.getByTestId("btn-open-dedupe-drawer").click();
      const dedupeDrawer = page.getByTestId("dedupe-drawer");
      await expect(dedupeDrawer).toBeVisible();
      const bridgedRow = page
        .locator('[data-testid="dedupe-candidate-row"]')
        .filter({ hasText: "别名词典召回" })
        .filter({ hasText: "消息中间件" });
      await expect(bridgedRow).toBeVisible();
      await expect(bridgedRow).toContainText("MessageQueue");
      await captureDrawerShot(page, captureDir, "dedupe-alias-bridge", themeLabel);

      await page.getByTestId(`btn-impact-preview-${bridgedFingerprint}`).click();
      await expect(impactModal).toBeVisible();
      await page.getByTestId("btn-cancel-impact-preview").click();
      await expect(impactModal).toBeHidden();
      await closeTopDrawer(page);
      await expect(dedupeDrawer).toBeHidden();
    };

    await verifyDrawersAndCapture("light");
    await ensureDarkTheme(page);
    await verifyDrawersAndCapture("dark");

    // 影响预览至少拉取 3 次（首开 + 3 跳切换 + 取消重开；双主题 ×2）；全程零写调用
    expect(impactFetchCount).toBeGreaterThanOrEqual(6);
    expect(apiWriteCalls).toEqual([]);
  });
});

// =============================================================================
// 剧本 27④：图谱连通分量筛选高亮与远簇提示只读列表（含双主题实拍）
// =============================================================================

test.describe("v3.1 M25 剧本 27④（真浏览器）：图谱分量高亮与远簇弱连接只读提示", () => {
  let stack: IsolatedFullStackHandle | undefined;

  test.afterEach(async () => {
    await stack?.stop();
    stack = undefined;
  });

  test("分量筛选非成员降透明、远簇提示纯只读零断言文案且画布零新增边", async ({ page }) => {
    test.setTimeout(150_000);
    const captureDir =
      process.env.M25_CAPTURE_SCREENSHOTS === "1"
        ? path.resolve(process.cwd(), "docs/reviews/v3.1-m25-assist-insights-preview")
        : null;
    if (captureDir) {
      fs.mkdirSync(captureDir, { recursive: true });
    }

    stack = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      prepareVault: (vaultDir) => {
        writeTextFile(
          vaultDir,
          "ontology/ontology.yaml",
          buildLegacyOntologyYamlWithoutM25Blocks(),
        );
      },
    });

    const api = new ApiClient(stack.apiBaseUrl, stack.vault);

    const createConcept = async (name: string, summary: string) => {
      const res = await api.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS,
        ConceptWriteResponseSchema,
        {
          name,
          summary,
          key_points: [`${name}要点占位（虚构）。`],
          domain_ids: [DEFAULT_DOMAIN_ID],
        },
        [200, 201],
      );
      return res.concept.id;
    };
    const createRelation = async (sourceId: string, targetId: string, rationale: string) => {
      const res = await api.expectSuccess(
        "POST",
        API_PATHS.RELATIONS,
        CreateRelationResponseSchema,
        {
          source_id: sourceId,
          target_id: targetId,
          relation_type: "RELATED_TO",
          rationale,
        },
      );
      return res.relation.id;
    };

    // 主分量：6 节点链（两端最短路径 5 跳 → 唯一远簇提示对）
    const chainNames = [
      "链路源点",
      "链路中继甲",
      "链路中继乙",
      "链路中继丙",
      "链路中继丁",
      "链路远端",
    ];
    const chainIds: string[] = [];
    const chainEdgeIds: string[] = [];
    for (const name of chainNames) {
      chainIds.push(await createConcept(name, `${name}（图谱分量链路虚构节点）。`));
    }
    for (let i = 0; i < chainIds.length - 1; i++) {
      chainEdgeIds.push(await createRelation(chainIds[i]!, chainIds[i + 1]!, `链路段 ${i + 1}`));
    }
    // 碎片环：3 节点 + 两个孤立点
    const cycleNames = ["环上枢纽", "环上成员甲", "环上成员乙"];
    const cycleIds: string[] = [];
    const cycleEdgeIds: string[] = [];
    for (const name of cycleNames) {
      cycleIds.push(await createConcept(name, `${name}（图谱碎片环虚构节点）。`));
    }
    cycleEdgeIds.push(await createRelation(cycleIds[0]!, cycleIds[1]!, "环上边一"));
    cycleEdgeIds.push(await createRelation(cycleIds[1]!, cycleIds[2]!, "环上边二"));
    cycleEdgeIds.push(await createRelation(cycleIds[2]!, cycleIds[0]!, "环上边三"));
    const isolatedId = await createConcept("孤岛概念甲", "孤立点分量成员（虚构）。");

    const relationsBefore = snapshotVaultFiles(stack.vault.dir, ["ontology/relations.yaml"]);
    const hints = await api.expectSuccess(
      "GET",
      API_PATHS.ASSIST_FAR_CLUSTER_HINTS,
      FarClusterHintsResponseSchema,
    );
    expect(hints.items).toHaveLength(1);
    const farHint = hints.items[0];
    expect(farHint?.shortest_path_hops).toBe(5);
    const farPairTestId = farHint
      ? `graph-far-cluster-pair-${farHint.left_concept_id}-${farHint.right_concept_id}`
      : "";

    await page.goto(`${stack.webBaseUrl}/#/glossary`, { waitUntil: "networkidle" });
    await navigateToView(page, "图谱");
    await expect(page.getByTestId("graph-svg")).toBeVisible();
    await expect(page.getByTestId("graph-component-filter")).toBeVisible();

    const nodeLocator = (conceptId: string) =>
      page.locator(`[data-testid="graph-node"][data-node-id="${conceptId}"]`);
    const edgeLocator = (relationId: string) =>
      page.locator(`[data-testid="graph-edge"][data-edge-id="${relationId}"]`);
    const edgeCountBefore = await page.locator('[data-testid="graph-edge"]').count();
    expect(edgeCountBefore).toBe(8);

    const verifyComponentFilterAndCapture = async (themeLabel: "light" | "dark") => {
      await page.getByTestId("graph-component-filter").click();
      const largestOption = page
        .locator(".ant-select-dropdown:visible .ant-select-item-option")
        .filter({ hasText: "分量 1（6 概念）" })
        .first();
      await expect(largestOption).toBeVisible();
      await largestOption.click();
      await expect(page.getByTestId("graph-component-filter")).toHaveAttribute(
        "data-selected-value",
        "1",
      );

      // 分量成员保持高亮，非成员（碎片环 / 孤立点）降透明
      await expect(nodeLocator(chainIds[0]!)).toHaveAttribute("data-dimmed", "false");
      await expect(nodeLocator(chainIds[5]!)).toHaveAttribute("data-dimmed", "false");
      await expect(nodeLocator(cycleIds[0]!)).toHaveAttribute("data-dimmed", "true");
      await expect(nodeLocator(isolatedId)).toHaveAttribute("data-dimmed", "true");
      await expect(edgeLocator(chainEdgeIds[0]!)).toHaveAttribute("data-dimmed", "false");
      await expect(edgeLocator(cycleEdgeIds[0]!)).toHaveAttribute("data-dimmed", "true");

      // 收起残留下拉后再实拍：以「可见下拉计数归零」语义闭环（不猜 antd 6 动画类名，
      // 选中后淡出中的下拉仍算可见，避免实拍框入淡出帧）
      await expect(page.locator(".ant-select-dropdown:visible")).toHaveCount(0, { timeout: 5_000 });
      await captureShot(page, captureDir, "graph-components", themeLabel);
    };

    const verifyFarClusterAndCapture = async (themeLabel: "light" | "dark") => {
      // 先确认无可见下拉：外点竞态会把刚开的气泡面板立刻收走（实测两主题均命中）
      await expect(page.locator(".ant-select-dropdown:visible")).toHaveCount(0, { timeout: 5_000 });
      await page.getByTestId("graph-far-cluster-button").click();
      const farPanel = page.getByTestId("graph-far-cluster-panel");
      await expect(farPanel).toBeVisible();
      const farPairButton = page.getByTestId(farPairTestId);
      await expect(farPairButton).toBeVisible();
      await expect(farPairButton).toContainText("5 跳");

      // 纯只读红线：不断言应连、不产出建议关系类型
      const panelText = await farPanel.innerText();
      expect(panelText).not.toContain("建议");
      expect(panelText).not.toContain("应连接");

      await expect(farPanel).toBeVisible();
      await page.waitForTimeout(300);
      await captureShot(page, captureDir, "graph-far-cluster", themeLabel);

      // 点击提示对仅画布同时高亮两端（其余降透明），不产生任何新边
      await farPairButton.click();
      await expect(nodeLocator(farHint?.left_concept_id ?? "")).toHaveAttribute(
        "data-dimmed",
        "false",
      );
      await expect(nodeLocator(farHint?.right_concept_id ?? "")).toHaveAttribute(
        "data-dimmed",
        "false",
      );
      await expect(nodeLocator(cycleIds[0]!)).toHaveAttribute("data-dimmed", "true");
      await expect(page.locator('[data-testid="graph-edge"]')).toHaveCount(edgeCountBefore);
    };

    await verifyComponentFilterAndCapture("light");
    await verifyFarClusterAndCapture("light");

    await ensureDarkTheme(page);
    await verifyComponentFilterAndCapture("dark");
    await verifyFarClusterAndCapture("dark");

    // 只读闭环：relations.yaml 未新增边（0 未确认边泄漏）
    assertSnapshotsUnchanged(stack.vault.dir, relationsBefore, "图谱洞察只读交互后 relations.yaml");
    await expect(page.locator('[data-testid="graph-edge"]')).toHaveCount(edgeCountBefore);
  });
});
