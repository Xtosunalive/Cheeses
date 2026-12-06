import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import {
  AiStatusResponseSchema,
  AuditLogsResponseSchema,
  CreateRelationResponseSchema,
  type DomainWriteResponse,
  DomainWriteResponseSchema,
  ListConceptsResponseSchema,
  ListDomainsResponseSchema,
  SecuritySettingsResponseSchema,
  apiPathHelpers,
} from "../../packages/shared/src/index.js";
import {
  type IsolatedFullStackHandle,
  appToast,
  expect,
  expectSyncIconRetired,
  navigateToView,
  startIsolatedFullStack,
  summaryInput,
  test,
} from "./browser-helpers.js";
import { assertNoPathLeakage, createConceptViaApi, scanLibraryViaApi } from "./fixtures.js";
import {
  ALLOWLIST_EMAIL,
  MOCK_API_KEY,
  MOCK_ID_CARD,
  MOCK_KEY_ENV_VAR,
  MOCK_LLM_MODEL,
  MOCK_NAME_PLACEHOLDER,
  MOCK_PERSON_NAME,
  MOCK_PHONE,
  PRIVATE_EMAIL,
  buildContaminatedNoteContent,
  buildMockAiEnv,
  buildMockAiEnvForTasks,
  buildPlainNoteContent,
  collectForbiddenPlaintexts,
  installPlaceholderRestoreScript,
  startMockLlmEndpoint,
} from "./m8-fixtures.js";

/**
 * M8 浏览器级 E2E（剧本 10 + AC-R7-07，GitHub #11 / #26）：
 * 12. 剧本 10① 知识域：退役同步图标 0 匹配、默认域卡片开关关闭、两步向导新建「工程笔记」
 * 13. 剧本 10② 模型槽位脱敏与连通测试（mock 端点成功路径 / 未配置明确报错 / 0 明文密钥）
 * 14. 剧本 10③ 未授权 403 ——【ADR-055 已于 M9 解封（QA），实测通过】
 * 15. 剧本 10④ PII 设置面（M8 可执行）：总开关 / 双模式 / 自建项 / 白名单 / 内置开关
 * 15b. 剧本 10④ PII 双模式云端出域实测 ——【ADR-055 已于 M9 解封（QA），服务端缺陷（候选概念
 *      name 占位符还原）已修复，含「回包还原 0 残留」在内全部断言实测通过；断言体未改动】
 * 16. 剧本 10⑤ 设置页统一「运行与审计流水」：类别筛选 / 保留天数 / 立即校准 / 重建搜索索引
 * 17. AC-R7-07 防串态：A 编辑中切 B 保存不串态 + 未保存守卫出口 + beforeunload
 *
 * 阶段 B 校准记录（对齐 Agent-Web 实际实现，原 PROVISIONAL 清单已全部落定）：
 * - 设置入口：NavRail 底部齿轮 data-testid="nav-settings"（role=menuitem，name=设置），
 *   点击直达 #/settings/zones；二级侧栏 Menu 项 data-testid="settings-menu-{zones|pii|models}"；
 *   M8 仅 3 个子页（「AI 发现与编译」与「本机 MCP 接入」卡按 ADR-055/范围归 M9/M10，不渲染）；
 * - 知识域：zone-card（data-zone-name / data-zone-default / data-ai-accessible）+
 *   zone-card-menu（默认域菜单无「删除」项）+ zone-ai-switch-{id}（aria-label「允许 AI / MCP 访问」）；
 *   向导 zone-wizard-modal（Steps 基本信息/关联知识范围）内 name-input / description-input /
 *   color-option-{6色} / match-tags-select（tags 模式，open=false）/ linked-concepts-select /
 *   linked-doc-tree + btn-wizard-prev/next/save；新建域按钮 btn-create-zone；
 * - 模型卡：ai-model-row-{task}（data-task-enabled，行内「密钥已配（${VAR}）」全角括号文案）+
 *   btn-test-model-{task}；结果为行内就近反馈（无 Toast）：
 *   成功 ai-model-test-ok-{task}「连通正常：model（ms）」/ 失败 ai-model-test-error-{task}；
 *   models/test 未配置返 200 {ok:false, error:缺失键位}（后端契约实测形态）；
 * - PII 面板：pii-master-switch（默认开）/ pii-mode-radio-{redact,skip}（AntD Radio，input
 *   以 value 定位）/ btn-create-pii-item + pii-item-form(name/match-type/pattern/placeholder
 *   input) 与弹窗页脚 btn-save-pii-item / pii-item-row(data-item-name) / 内置开关
 *   pii-builtin-switch-{api_key|cn_id_card|cn_phone|email} / 白名单 pii-allowlist-input +
 *   btn-add-allowlist + pii-allowlist-chip；写通道为 PATCH /api/settings/pii 的
 *   allowlist_add/allowlist_remove/builtin_categories（Contract 已扩展，矛盾②已解）；
 * - v1.1 分卡（ADR-064）+ ADR-067 拆卡：「运行维护」卡 audit-maintenance-card（action-calibrate /
 *   action-rebuild-index，Popconfirm「确认重建本地搜索索引？」沿用）+「文件同步」卡 audit-sync-card
 *   （sync 条目）+「AI 审计」卡 audit-logs-panel（audit-retention-select 选项
 *   [1,7,30,90,180,365,730,1095,1825,3650] 天，M8 无 60 + audit-category-filter Segmented
 *   全部|AI 调用|隐私处理|MCP 访问 过滤 data-category=llm_call|pii_event|mcp_query）；
 * - AC-R7-07 守卫（lib/unsaved-guard.ts）：AntApp modal.confirm → .ant-modal-confirm，
 *   标题「存在未保存的修改」、okText「放弃修改并离开」、cancelText「留在本页继续编辑」；
 *   beforeunload 经 window 级监听（脏会话存在时 preventDefault）。
 */

const SETTINGS_MENUS = {
  zones: "settings-menu-zones",
  privacy: "settings-menu-privacy",
  models: "settings-menu-models",
  logs: "settings-menu-logs",
} as const;

const SETTINGS_PANEL_CONTENT = {
  zones: "settings-zones-panel",
  privacy: "settings-privacy-panel",
  models: "settings-models-panel",
  logs: "settings-logs-panel",
} as const;

type SettingsPanelName = keyof typeof SETTINGS_MENUS;

/** 打开 设置 → 指定子页（齿轮入口 → 二级侧栏 Menu 项，实际落地形态）。 */
async function openSettingsPanel(page: Page, panel: SettingsPanelName): Promise<void> {
  const gear = page.getByTestId("nav-settings");
  await expect(gear).toBeVisible();
  await gear.click();
  // 指针离开导航栏让浮层收起，避免遮挡设置二级侧栏
  await page.mouse.move(720, 400);
  const menuItem = page.getByTestId(SETTINGS_MENUS[panel]);
  await expect(menuItem).toBeVisible();
  await menuItem.click();
  await expect(page.getByTestId(SETTINGS_PANEL_CONTENT[panel])).toBeVisible();
}

/** 0 明文出域断言（页面文本 / API 载荷共用）：对抗样本明文一律 0 命中。 */
function assertNoForbiddenPlaintext(serialized: string, context: string): void {
  for (const needle of collectForbiddenPlaintexts()) {
    expect(
      serialized.includes(needle),
      `${context} 出现对抗样本明文 "${needle.slice(0, 12)}…"`,
    ).toBe(false);
  }
}

/** 隔离 API 交叉核对辅助：fetch + 契约 parse + 路径泄露红线。 */
async function fetchIsolatedJson<T>(
  stack: IsolatedFullStackHandle,
  routePath: string,
  parse: (raw: unknown) => T,
  init?: { method?: "POST" | "PATCH"; body?: unknown },
): Promise<T> {
  const res = await fetch(`${stack.apiBaseUrl}${routePath}`, {
    method: init?.method ?? "GET",
    headers: init?.body === undefined ? undefined : { "content-type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(15_000),
  });
  const rawText = await res.text();
  assertNoPathLeakage(rawText, stack.vault, `${init?.method ?? "GET"} ${routePath}`);
  if (!res.ok) {
    throw new Error(
      `${init?.method ?? "GET"} ${routePath} 失败: HTTP ${res.status}: ${rawText.slice(0, 300)}`,
    );
  }
  return parse(JSON.parse(rawText));
}

/** 经契约 API 建域（两步向导的 API 等价通道，用于非知识域用例的快速播种）。 */
async function createDomainViaApi(
  stack: IsolatedFullStackHandle,
  body: {
    name: string;
    description?: string;
    color?: "sky" | "pink";
    match_tags?: string[];
  },
): Promise<DomainWriteResponse> {
  return fetchIsolatedJson(stack, "/api/domains", DomainWriteResponseSchema.parse, {
    method: "POST",
    body,
  });
}

function writeNote(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

test.describe("cheeses v1.0 M8 浏览器级 E2E（剧本 10：知识域 / 模型连通 / PII / 统一流水 + AC-R7-07 防串态）", () => {
  test("12. 剧本 10① 知识域（v1.3 纯语义化）：顶栏同步图标退役 0 匹配、全页无 ai_accessible 授权开关、两步向导新建「工程笔记」(#架构) (AC-R8-01 / AC-R13-01 / ADR-054 / ADR-049)", async ({
    page,
  }) => {
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({});
    const vaultDir = stack.vault.dir;
    try {
      writeNote(
        vaultDir,
        "notes/arch-note.md",
        [
          "---",
          "title: 架构标签笔记",
          "tags:",
          "  - 架构",
          "---",
          "# 架构标签笔记",
          "",
          "本笔记带 #架构 标签，应被「工程笔记」域按 match_tags 逻辑关联。",
          "",
        ].join("\n"),
      );
      await scanLibraryViaApi(stack.apiBaseUrl);

      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });

      // ① ADR-054：顶栏仅留 ⌘K 与主题切换，同步图标全站 0 匹配
      await expectSyncIconRetired(page);

      // ② 齿轮 → 设置 → 知识域；默认域卡片存在；v1.3 全页零授权开关（域回归纯语义空间）
      await openSettingsPanel(page, "zones");
      const defaultCard = page.locator('[data-testid="zone-card"][data-zone-default="true"]');
      await expect(defaultCard).toBeVisible();
      await expect(defaultCard).toContainText("默认知识域");
      await expect(defaultCard).not.toHaveAttribute("data-ai-accessible");
      await expect(defaultCard.locator(".ant-switch")).toHaveCount(0);
      await expect(page.getByRole("switch", { name: "允许 AI / MCP 访问" })).toHaveCount(0);

      // 默认域 ⋮ 菜单不提供「删除」项（VAL-07 默认域不可删，兜底 409 由 API 段实证）
      await defaultCard.getByTestId("zone-card-menu").click();
      const zoneMenu = page.locator(".ant-dropdown").filter({ hasText: "进入配置" });
      await expect(zoneMenu).toBeVisible();
      await expect(zoneMenu.getByRole("menuitem", { name: /删除/ })).toHaveCount(0);
      await page.keyboard.press("Escape");

      // ③ 轻量新建弹窗 → 创建后直达知识域详情页配置 match_tags #架构 → 保存 → 返回卡片并复进验证不重置
      await page.getByTestId("btn-create-zone").click();
      const createModal = page.getByTestId("create-zone-modal").locator(".ant-modal");
      await expect(createModal).toBeVisible();

      await createModal.getByTestId("name-input").fill("工程笔记");
      await createModal.getByTestId("color-option-sky").click();
      await createModal.getByTestId("description-input").fill("软件架构与开发实践逻辑域");
      await createModal.getByTestId("btn-create-zone-submit").click();
      await expect(createModal).toBeHidden();

      const detailPage = page.getByTestId("zone-detail-page");
      await expect(detailPage).toBeVisible();
      await detailPage.getByTestId("match-tags-select").click();
      await page.keyboard.type("架构");
      await page.keyboard.press("Enter");
      await Promise.all([
        page.waitForResponse(
          (res) => res.url().includes("/api/domains/") && res.request().method() === "PATCH",
        ),
        detailPage.getByTestId("btn-save-zone").click(),
      ]);
      await detailPage.getByTestId("btn-back-to-zones").click();

      // 直接点击新域卡片本体进入详情页，确认已保存的 match_tags 完整回显不重置
      const engineeringCard = page.locator('[data-testid="zone-card"][data-zone-name="工程笔记"]');
      await expect(engineeringCard).toBeVisible();
      await expect(engineeringCard).not.toHaveAttribute("data-ai-accessible");
      await expect(engineeringCard).toContainText("标签：架构");
      await engineeringCard.click();
      await expect(page.getByTestId("zone-detail-page")).toBeVisible();
      await expect(page.getByTestId("zone-detail-page")).toContainText("架构");
      await page.getByTestId("btn-back-to-zones").click();

      // ④ v1.3（ADR-073）：知识域卡片与详情页零「允许 AI / MCP 访问」授权开关（防回潮）；
      // 访问边界唯一由「语义编译允许范围 / MCP 开放范围」两卡承载
      await expect(page.getByRole("switch", { name: "允许 AI / MCP 访问" })).toHaveCount(0);
      await expect(page.getByTestId("settings-zones-panel").locator(".ant-switch")).toHaveCount(0);

      // ⑤ API + 真身磁盘双核对：域写入 ontology.yaml#domains[]；响应与磁盘均零 ai_accessible
      const domains = await fetchIsolatedJson(
        stack,
        "/api/domains",
        ListDomainsResponseSchema.parse,
      );
      const engineering = domains.domains.find((d) => d.name === "工程笔记");
      assertNoPathLeakage(JSON.stringify(domains), stack.vault, "GET /api/domains");
      expect(engineering, "新建域必须出现在 domains 列表").toBeTruthy();
      expect("ai_accessible" in engineering!).toBe(false);
      expect(engineering!.match_tags.some((t) => t.replace(/^#/, "") === "架构")).toBe(true);
      const defaultDomain = domains.domains.find((d) => d.name === "默认知识域");
      expect(defaultDomain).toBeTruthy();
      expect("ai_accessible" in defaultDomain!).toBe(false);

      const ontologyText = fs.readFileSync(path.join(vaultDir, "ontology/ontology.yaml"), "utf8");
      expect(ontologyText.includes("工程笔记")).toBe(true);
      expect(ontologyText.includes("match_tags")).toBe(true);
      expect(ontologyText.includes("ai_accessible")).toBe(false);

      await expectSyncIconRetired(page);
    } finally {
      await stack.stop();
    }
  });

  test("13. 剧本 10② 模型槽位脱敏与连通测试：mock 端点成功路径、未配置槽位明确报错绝不回落、页面与 API 0 明文密钥 (AC-R8-02 / EC-12)", async ({
    page,
  }) => {
    const mock = await startMockLlmEndpoint();
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      extraEnv: buildMockAiEnv(mock),
    });
    try {
      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
      await openSettingsPanel(page, "models");

      // ① 槽位状态卡：discovery 已配置（脱敏形态），clustering 未配置（已关闭）
      const discoveryRow = page.getByTestId("ai-model-row-discovery");
      const clusteringRow = page.getByTestId("ai-model-row-clustering");
      await expect(discoveryRow).toBeVisible();
      await expect(discoveryRow).toContainText(`127.0.0.1:${mock.port}`);
      await expect(discoveryRow).toContainText(MOCK_LLM_MODEL);
      await expect(discoveryRow).toContainText(`\${${MOCK_KEY_ENV_VAR}}`);
      await expect(clusteringRow).toBeVisible();
      await expect(clusteringRow).toHaveAttribute("data-task-enabled", "false");
      await expect(clusteringRow).toContainText(/未配置/);

      // ② 页面文本 0 明文密钥
      const pageText = await page.locator("body").innerText();
      assertNoForbiddenPlaintext(pageText, "设置页模型卡 DOM");
      assertNoPathLeakage(pageText, stack.vault, "设置页模型卡 DOM");

      // ③ 测试连通成功路径：真实打到 mock 端点、服务端携带 Bearer（UI 侧 0 明文）+ 行内成功反馈
      mock.clearRequests();
      await Promise.all([
        page.waitForResponse(
          (res) => res.url().includes("/api/ai/models/test") && res.request().method() === "POST",
        ),
        page.getByTestId("btn-test-model-discovery").click(),
      ]);
      const okBadge = page.getByTestId("ai-model-test-ok-discovery");
      await expect(okBadge).toBeVisible();
      await expect(okBadge).toContainText("连通正常");
      await expect(okBadge).toContainText(MOCK_LLM_MODEL);
      expect(mock.requests.length).toBeGreaterThanOrEqual(1);
      expect(mock.requests[0]!.authorization).toBe(`Bearer ${MOCK_API_KEY}`);

      // ④ 未配置路径：clustering 行内明确报错（含缺失键位，绝不静默回落到 discovery mock 端点）
      const mockCountBefore = mock.requests.length;
      await Promise.all([
        page.waitForResponse(
          (res) => res.url().includes("/api/ai/models/test") && res.request().method() === "POST",
        ),
        page.getByTestId("btn-test-model-clustering").click(),
      ]);
      const errorBadge = page.getByTestId("ai-model-test-error-clustering");
      await expect(errorBadge).toBeVisible();
      await expect(errorBadge).toContainText(/未配置|配置|CHEESES_AI_CLUSTERING/);
      expect(mock.requests.length).toBe(mockCountBefore);

      // ⑤ API 交叉核对：/api/ai/status 与 /api/settings/security 0 明文密钥
      const aiStatus = await fetchIsolatedJson(
        stack,
        "/api/ai/status",
        AiStatusResponseSchema.parse,
      );
      const statusText = JSON.stringify(aiStatus);
      assertNoForbiddenPlaintext(statusText, "GET /api/ai/status");
      const discoverySlot = aiStatus.models.find((m) => m.task === "discovery");
      expect(discoverySlot?.enabled).toBe(true);
      expect(discoverySlot?.api_key_var).toBe(MOCK_KEY_ENV_VAR);
      expect(discoverySlot?.api_key_configured).toBe(true);

      const security = await fetchIsolatedJson(
        stack,
        "/api/settings/security",
        SecuritySettingsResponseSchema.parse,
      );
      assertNoForbiddenPlaintext(JSON.stringify(security), "GET /api/settings/security");
      expect(security.mcp_token_masked).toMatch(/^[0-9a-f]{4}•{12}[0-9a-f]{4}$/);
      expect(security.pii.mode).toBe("redact_and_restore");
    } finally {
      await stack.stop();
      await mock.stop();
    }
  });

  test("14. 剧本 10③（v1.3 策略门）范围外 Fail-Closed：白名单外文档点「AI 发现」403 AI_CONSENT_REQUIRED → 前台就地弹单次确认框、云端 0 请求 (AC-R13-06 / AC-R8-01)", async ({
    page,
  }) => {
    // M9 解封注：真实发现链路 + Vite 冷启动显著加长用时，60s 默认预算不足（断言体不变）
    test.setTimeout(120_000);
    const mock = await startMockLlmEndpoint();
    // v1.3 单次确认只在云端模型通道触发（本机回环模型免白名单直通），故出域槽位指向
    // 非回环「云端形态」端点
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      extraEnv: buildMockAiEnvForTasks(mock, ["discovery"], { endpoint: "cloud" }),
    });
    const vaultDir = stack.vault.dir;
    try {
      writeNote(vaultDir, "notes/private-only.md", buildPlainNoteContent(["私密"]));
      writeNote(vaultDir, "notes/both-tags.md", buildPlainNoteContent(["架构", "私密"]));
      await scanLibraryViaApi(stack.apiBaseUrl);
      // v1.3：域纯语义化（无授权字段）——即便文档按标签落入主题域，云端 AI 白名单
      // （access_policy.ai_processing）保持全空 Fail-Closed，发现必须就地单次确认
      await createDomainViaApi(stack, {
        name: "工程笔记",
        description: "主题域（对照：域归属不等于云端 AI 授权）",
        color: "sky",
        match_tags: ["架构"],
      });
      await createDomainViaApi(stack, {
        name: "个人空间",
        description: "私有主题域",
        color: "pink",
        match_tags: ["私密"],
      });

      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
      await navigateToView(page, "文档库");

      // ① 私有主题域文档：点「AI 发现」→ 403 AI_CONSENT_REQUIRED → 就地弹单次确认框（非死胡同 403）
      await page
        .locator('[data-testid="doc-tree-file"][data-doc-path="notes/private-only.md"]')
        .click();
      const discoverResponse403 = page.waitForResponse(
        (res) => res.url().includes("/api/ai/discovery/run") && res.request().method() === "POST",
      );
      await page.getByTestId("action-ai-discover").click();
      const rejected = await discoverResponse403;
      expect(rejected.status()).toBe(403);

      // AntD Modal 的 data-testid 落在零尺寸 .ant-modal-root 上：可见性改用 dialog 角色定位
      // ADR-083：纯原子单次确认窗，只做「仅本次分析本文」并附设置深链，零跨职责「允许目录」按钮
      const consentDialog = page.getByRole("dialog", { name: "允许本次发往云端分析？" });
      await expect(consentDialog).toBeVisible();
      await expect(page.getByTestId("btn-ai-consent-once")).toBeVisible();
      await expect(page.getByTestId("btn-ai-consent-allow-scope")).toHaveCount(0);
      await expect(page.getByTestId("link-ai-consent-goto-scope")).toHaveAttribute(
        "href",
        "#/settings/ai-discovery",
      );
      expect(mock.requests.length).toBe(0);
      // 取消确认：弹窗就地收起，不发生任何出网
      await page.getByTestId("btn-ai-consent-cancel").click();
      await expect(consentDialog).toBeHidden();

      // ② 双标文档（#架构 × #私密）：v1.3 域归属不再决定授权，同样范围外就地确认
      await navigateToView(page, "文档库");
      await page
        .locator('[data-testid="doc-tree-file"][data-doc-path="notes/both-tags.md"]')
        .click();
      const discoverResponse403b = page.waitForResponse(
        (res) => res.url().includes("/api/ai/discovery/run") && res.request().method() === "POST",
      );
      await page.getByTestId("action-ai-discover").click();
      expect((await discoverResponse403b).status()).toBe(403);
      await expect(page.getByRole("dialog", { name: "允许本次发往云端分析？" })).toBeVisible();
      expect(mock.requests.length).toBe(0);

      // ③ API 交叉核对：403 错误信封错误码为 AI_CONSENT_REQUIRED（未带 one_time_consent）
      const treeDocs = (
        await fetchIsolatedJson(
          stack,
          "/api/documents/tree",
          (raw: unknown) => raw as { items: Array<{ id: string; relative_path: string }> },
        )
      ).items;
      const privateDocId = treeDocs.find((d) => d.relative_path === "notes/private-only.md")!.id;
      const direct = await fetch(`${stack.apiBaseUrl}/api/ai/discovery/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "document", document_id: privateDocId }),
        signal: AbortSignal.timeout(15_000),
      });
      expect(direct.status).toBe(403);
      const envelope = (await direct.json()) as { error?: { code?: string } };
      expect(envelope.error?.code).toBe("AI_CONSENT_REQUIRED");
    } finally {
      await stack.stop();
      await mock.stop();
    }
  });

  test("15. 剧本 10④ PII 设置面：总开关默认开启、双处置模式切换持久化、自建个人信息项与白名单写通道 (AC-R8-03 / ADR-051；云端出域实测见 15b / ADR-055)", async ({
    page,
  }) => {
    const mock = await startMockLlmEndpoint();
    // ADR-083：云端处置模式 radio 仅在云端模型下渲染（本机回环直通时结构隐藏），本用例测云端 PII 设置面
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      extraEnv: buildMockAiEnvForTasks(mock, ["discovery"], { endpoint: "cloud" }),
    });
    try {
      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });

      // ① 设置 → 隐私保护：单卡父子结构，总开关默认开启，默认模式=自动隐藏后还原
      await openSettingsPanel(page, "privacy");
      await expect(page.getByTestId("pii-master-switch")).toHaveAttribute("aria-checked", "true");
      await expect(page.locator('input[type="radio"][value="redact_and_restore"]')).toBeChecked();

      // v1.1 分卡（ADR-064）：保护开关 / 清单 / 白名单三卡平铺，不再折叠
      await expect(page.getByTestId("pii-items-card")).toBeVisible();
      await expect(page.getByTestId("pii-allowlist-card")).toBeVisible();
      await expect(page.getByTestId("pii-items-section")).toBeVisible();
      await expect(page.getByTestId("pii-allowlist-section")).toBeVisible();

      // ② [+ 新建个人信息项]：精确词 柳知秋 → 占位符 [REDACTED_NAME]（弹窗页脚保存）
      await page.getByTestId("btn-create-pii-item").click();
      const itemForm = page.getByTestId("pii-item-form");
      await expect(itemForm).toBeVisible();
      await page.getByTestId("pii-item-name-input").fill("真实姓名");
      await page.getByTestId("pii-item-pattern-input").fill(MOCK_PERSON_NAME);
      await page.getByTestId("pii-item-placeholder-input").fill(MOCK_NAME_PLACEHOLDER);
      await Promise.all([
        page.waitForResponse(
          (res) => res.url().includes("/api/settings/pii") && res.request().method() === "POST",
        ),
        page.getByTestId("btn-save-pii-item").click(),
      ]);
      const itemRow = page.locator('[data-testid="pii-item-row"][data-item-name="真实姓名"]');
      await expect(itemRow).toBeVisible();
      await expect(itemRow).toContainText(MOCK_PERSON_NAME);
      await expect(itemRow).toContainText(MOCK_NAME_PLACEHOLDER);

      // ③ 例外放行白名单：demo@example.com 添加后成 Chip（仅存本机不入 Git）
      await page.getByTestId("pii-allowlist-input").fill(ALLOWLIST_EMAIL);
      await Promise.all([
        page.waitForResponse(
          (res) => res.url().includes("/api/settings/pii") && res.request().method() === "PATCH",
        ),
        page.getByTestId("btn-add-allowlist").click(),
      ]);
      await expect(
        page.locator(`[data-testid="pii-allowlist-chip"][data-entry="${ALLOWLIST_EMAIL}"]`),
      ).toBeVisible();

      // ④ API 交叉核对：自建项与白名单均已写入本机安全配置（0600 local-security.json）
      const securityAfterUi = await fetchIsolatedJson(
        stack,
        "/api/settings/security",
        SecuritySettingsResponseSchema.parse,
      );
      expect(
        securityAfterUi.pii.custom_items.some(
          (item) => item.pattern === MOCK_PERSON_NAME && item.placeholder === MOCK_NAME_PLACEHOLDER,
        ),
      ).toBe(true);
      expect(securityAfterUi.pii.allowlist).toContain(ALLOWLIST_EMAIL);

      // ⑤ 双处置模式切换持久化：radio 切「含隐私则跳过」→ PATCH 落盘 → UI 与 API 双核对
      const skipRadio = page.locator('input[type="radio"][value="skip_document"]');
      await Promise.all([
        page.waitForResponse(
          (res) => res.url().includes("/api/settings/pii") && res.request().method() === "PATCH",
        ),
        skipRadio.click(),
      ]);
      await expect(skipRadio).toBeChecked();
      const securitySkipped = await fetchIsolatedJson(
        stack,
        "/api/settings/security",
        SecuritySettingsResponseSchema.parse,
      );
      expect(securitySkipped.pii.mode).toBe("skip_document");

      // ⑥ 内置规则勾选（api_key）：取消勾选 → PATCH 生效 → 复原
      const apiKeyCheckbox = page.getByTestId("pii-builtin-switch-api_key");
      await Promise.all([
        page.waitForResponse(
          (res) => res.url().includes("/api/settings/pii") && res.request().method() === "PATCH",
        ),
        apiKeyCheckbox.click(),
      ]);
      await expect(apiKeyCheckbox).not.toBeChecked();
      const securityBuiltinOff = await fetchIsolatedJson(
        stack,
        "/api/settings/security",
        SecuritySettingsResponseSchema.parse,
      );
      expect(securityBuiltinOff.pii.builtin_categories.api_key).toBe(false);
      await Promise.all([
        page.waitForResponse(
          (res) => res.url().includes("/api/settings/pii") && res.request().method() === "PATCH",
        ),
        apiKeyCheckbox.click(),
      ]);
      await expect(apiKeyCheckbox).toBeChecked();

      // ⑦ 切回默认「自动隐藏后还原」
      const redactRadio = page.locator('input[type="radio"][value="redact_and_restore"]');
      await Promise.all([
        page.waitForResponse(
          (res) => res.url().includes("/api/settings/pii") && res.request().method() === "PATCH",
        ),
        redactRadio.click(),
      ]);
      await expect(redactRadio).toBeChecked();

      // ⑧ 设置页 0 对抗样本明文
      const panelText = await page.getByTestId("settings-privacy-panel").innerText();
      for (const needle of [MOCK_API_KEY, PRIVATE_EMAIL, MOCK_ID_CARD, MOCK_PHONE]) {
        expect(
          panelText.includes(needle),
          `PII 设置面板出现未配置的对抗样本明文 "${needle.slice(0, 12)}…"`,
        ).toBe(false);
      }

      // ⑨ ADR-056 自动只读 PII 标记 + 关闭开关后保留既有标记
      writeNote(stack.vault.dir, "notes/pii-tagged.md", buildContaminatedNoteContent("架构"));
      await scanLibraryViaApi(stack.apiBaseUrl);
      await navigateToView(page, "文档库");
      const piiRow = page.locator(
        '[data-testid="doc-tree-file"][data-doc-path="notes/pii-tagged.md"]',
      );
      await expect(piiRow).toBeVisible();
      await expect(piiRow.getByTestId("doc-tree-pii-tag")).toBeVisible();

      // 关闭隐私保护后重新扫描，已有 PII 标记必须保留
      await openSettingsPanel(page, "privacy");
      await Promise.all([
        page.waitForResponse(
          (res) => res.url().includes("/api/settings/pii") && res.request().method() === "PATCH",
        ),
        page.getByTestId("pii-master-switch").click(),
      ]);
      await scanLibraryViaApi(stack.apiBaseUrl);
      await navigateToView(page, "文档库");
      await expect(piiRow.getByTestId("doc-tree-pii-tag")).toBeVisible();
    } finally {
      await stack.stop();
      await mock.stop();
    }
  });

  test("15b. 剧本 10④ PII 双模式云端出域实测：自动跳过零阻塞弹窗、自动脱敏还原出域占位符与白名单豁免、回包还原 0 残留 (AC-R8-03 / EC-13)", async ({
    page,
  }) => {
    // M9 解封注：真实发现链路 + Vite 冷启动显著加长用时，60s 默认预算不足（断言体不变）
    test.setTimeout(120_000);
    const mock = await startMockLlmEndpoint();
    // PII 双模式用例必须把出域槽位指向非回环「云端形态」端点（守卫对回环端点按 ADR-051 直通不拦）
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      extraEnv: buildMockAiEnvForTasks(mock, ["discovery"], { endpoint: "cloud" }),
    });
    const vaultDir = stack.vault.dir;
    try {
      writeNote(vaultDir, "notes/authorized-pii.md", buildContaminatedNoteContent("架构"));
      await scanLibraryViaApi(stack.apiBaseUrl);
      await createDomainViaApi(stack, {
        name: "工程笔记",
        description: "主题域",
        color: "sky",
        match_tags: ["架构"],
      });
      // v1.3（ADR-073）：云端白名单经 access-policy 生效——notes/ 目录加入 ai_processing
      // （出域槽位为非回环「云端形态」，白名单门必须真实放行本篇）
      await fetchIsolatedJson(
        stack,
        "/api/settings/access-policy",
        (raw: unknown) =>
          raw as { access_policy: { ai_processing: { allowed_dir_prefixes: string[] } } },
        {
          method: "PATCH",
          body: { ai_processing: { allowed_dir_prefixes: ["notes"] } },
        },
      );

      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });

      // PII 策略播种（设置面 UI 通道已由用例 15 覆盖，此处走等价 API 通道保证独立可跑）：
      // 自建个人信息项 + 白名单 + 先切「自动跳过」模式
      await fetchIsolatedJson(
        stack,
        "/api/settings/pii/items",
        SecuritySettingsResponseSchema.parse,
        {
          method: "POST",
          body: {
            name: "真实姓名",
            match_type: "exact",
            pattern: MOCK_PERSON_NAME,
            placeholder: MOCK_NAME_PLACEHOLDER,
          },
        },
      );
      await fetchIsolatedJson(stack, "/api/settings/pii", SecuritySettingsResponseSchema.parse, {
        method: "PATCH",
        body: { allowlist_add: [ALLOWLIST_EMAIL] },
      });
      await fetchIsolatedJson(stack, "/api/settings/pii", SecuritySettingsResponseSchema.parse, {
        method: "PATCH",
        body: { mode: "skip_document" },
      });

      // ⑤ 自动跳过模式：授权对抗笔记触发发现 → 零阻塞弹窗跳过、摘要标明命中、云端 0 出域
      await navigateToView(page, "文档库");
      await page
        .locator('[data-testid="doc-tree-file"][data-doc-path="notes/authorized-pii.md"]')
        .click();
      mock.clearRequests();
      const skipResponse = page.waitForResponse(
        (res) => res.url().includes("/api/ai/discovery/run") && res.request().method() === "POST",
      );
      await page.getByTestId("action-ai-discover").click();
      const skipJson = (await (await skipResponse).json()) as { pii_skipped_count?: number };
      expect(skipJson.pii_skipped_count).toBeGreaterThanOrEqual(1);
      // 零阻塞大弹窗：全过程不得出现要求人工逐条确认的 PII 弹窗
      await expect(page.locator(".ant-modal-confirm")).toHaveCount(0);
      await expect(appToast(page)).toBeVisible();
      expect(mock.requests.length).toBe(0);
      // 校准注（M9 解封）：首次点击后虚拟鼠标停在按钮位，成功 Toast 右上角弹出后被
      // 鼠标悬停（AntD pauseOnHover 永不消隐并拦截后续点击，见 browser-helpers
      // clickCapsuleCalibrate 既有注释）——主动移开鼠标让 Toast 消隐再二次触发。
      await page.mouse.move(640, 400);

      // ⑥ 切回「自动脱敏并继续」再触发：出域请求体占位符替换 + 白名单豁免
      await fetchIsolatedJson(stack, "/api/settings/pii", SecuritySettingsResponseSchema.parse, {
        method: "PATCH",
        body: { mode: "redact_and_restore" },
      });
      installPlaceholderRestoreScript(mock);
      mock.clearRequests();

      const redactResponse = page.waitForResponse(
        (res) => res.url().includes("/api/ai/discovery/run") && res.request().method() === "POST",
      );
      await page.getByTestId("action-ai-discover").click();
      const redactRes = await redactResponse;
      expect(redactRes.status()).toBe(200);
      await expect(page.locator(".ant-modal-confirm")).toHaveCount(0);

      const outbound = mock.requests.map((r) => r.rawBody).join("\n");
      expect(outbound.length).toBeGreaterThan(0);
      expect(outbound.includes(MOCK_NAME_PLACEHOLDER)).toBe(true);
      expect(outbound.includes(ALLOWLIST_EMAIL)).toBe(true);
      assertNoForbiddenPlaintext(outbound, "出域请求体（浏览器剧本 10④）");

      // ⑦ 回包还原：派生提案与「待确认」UI 0 残留占位符（PROVISIONAL 随 M9 契约校准）
      const pending = await fetchIsolatedJson(
        stack,
        "/api/concepts?status=pending",
        ListConceptsResponseSchema.parse,
      );
      const pendingText = JSON.stringify(pending);
      expect(pendingText.includes(MOCK_NAME_PLACEHOLDER)).toBe(false);
      expect(pending.items.some((c) => c.name.includes(MOCK_PERSON_NAME))).toBe(true);

      await navigateToView(page, "概念库");
      const pendingTab = page
        .getByRole("tab", { name: /待确认/ })
        .or(page.getByRole("button", { name: /待确认/ }))
        .first();
      await expect(pendingTab).toBeVisible();
      await pendingTab.click();
      // 等还原后的候选卡片实际渲染（列表查询异步），再取整页文本断言 0 占位符残留
      await expect(page.getByText(`${MOCK_PERSON_NAME}注意事项`).first()).toBeVisible();
      const pendingUiText = await page.locator("body").innerText();
      expect(pendingUiText.includes(MOCK_NAME_PLACEHOLDER)).toBe(false);
      expect(pendingUiText.includes(MOCK_PERSON_NAME)).toBe(true);
      // 还原语义校准（ADR-051）：人名经当次内存还原后允许出现在本机派生提案 UI（页面
      // DOM 非出域面；0 明文出域红线由上方 mock 出域请求体断言承担）——其余非还原类
      // 对抗样本（密钥/邮箱/证件/手机号）仍严禁出现在提案与页面中。
      for (const needle of [MOCK_API_KEY, PRIVATE_EMAIL, MOCK_ID_CARD, MOCK_PHONE]) {
        expect(
          pendingUiText.includes(needle),
          `概念库待确认 UI 出现非还原类对抗样本明文 "${needle.slice(0, 12)}…"`,
        ).toBe(false);
      }
    } finally {
      await stack.stop();
      await mock.stop();
    }
  });

  test("16. 剧本 10⑤ 设置页统一「运行与审计流水」：类别筛选、保留天数生效、兜底「立即校准｜重建搜索索引」成功反馈 (AC-R8-04 / AC-R6-01 / ADR-054)", async ({
    page,
  }) => {
    const mock = await startMockLlmEndpoint();
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      extraEnv: buildMockAiEnv(mock),
    });
    const vaultDir = stack.vault.dir;
    try {
      writeNote(vaultDir, "notes/audit-flow.md", "# 审计流水样本\n\n统一流水筛选观察文档。\n");
      await scanLibraryViaApi(stack.apiBaseUrl);

      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
      await openSettingsPanel(page, "models");

      // 先制造一条 llm_call：在「模型」页点 discovery「测试连通」
      await Promise.all([
        page.waitForResponse(
          (res) => res.url().includes("/api/ai/models/test") && res.request().method() === "POST",
        ),
        page.getByTestId("btn-test-model-discovery").click(),
      ]);
      await expect(page.getByTestId("ai-model-test-ok-discovery")).toBeVisible();

      // 切到独立「运行日志」子页查看统一流水与维护动作（ADR-056）
      await page.getByTestId("settings-menu-logs").click();
      await expect(page.getByTestId("settings-logs-panel")).toBeVisible();

      // ① ADR-067：文件同步与 AI 审计拆卡分别呈现（API 仍单端点合并返回，不含正文）
      const syncCard = page.getByTestId("audit-sync-card");
      const auditPanel = page.getByTestId("audit-logs-panel");
      await expect(syncCard).toBeVisible();
      await expect(auditPanel).toBeVisible();
      await expect(syncCard.getByTestId("audit-log-item").first()).toBeVisible();
      const syncCardText = await syncCard.innerText();
      assertNoForbiddenPlaintext(syncCardText, "文件同步面板");
      assertNoPathLeakage(syncCardText, stack.vault, "文件同步面板");
      await expect(auditPanel.getByTestId("audit-log-item").first()).toBeVisible();
      const auditPanelText = await auditPanel.innerText();
      assertNoForbiddenPlaintext(auditPanelText, "AI 审计面板");
      assertNoPathLeakage(auditPanelText, stack.vault, "AI 审计面板");

      // ② AI 审计卡子类筛选（Segmented 全部|AI 调用|隐私处理|MCP 访问）：AI 调用 → 仅 llm_call
      const categoryFilter = page.getByTestId("audit-category-filter");
      const collectCategories = async (): Promise<string[]> => {
        const items = auditPanel.getByTestId("audit-log-item");
        const categories = new Set<string>();
        const count = await items.count();
        for (let i = 0; i < count; i++) {
          categories.add((await items.nth(i).getAttribute("data-category")) ?? "");
        }
        return [...categories];
      };
      await categoryFilter.getByText("AI 调用", { exact: true }).click();
      await expect.poll(collectCategories, { timeout: 5_000 }).toEqual(["llm_call"]);

      await categoryFilter.getByText("全部", { exact: true }).click();

      // ③ 调整保留天数生效（选项含 180 天；等待 PATCH 落盘后再回读 API）
      const retentionSelect = page.getByTestId("audit-retention-select");
      await retentionSelect.click();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes("/api/settings/audit-retention") &&
            res.request().method() === "PATCH",
        ),
        page.locator(".ant-select-item-option", { hasText: "180 天" }).first().click(),
      ]);
      const logsAfterRetention = await fetchIsolatedJson(
        stack,
        "/api/audit/logs?limit=10",
        AuditLogsResponseSchema.parse,
      );
      expect(logsAfterRetention.retention_days).toBe(180);

      // ④ 兜底「立即校准」（POST /api/library/scan）行内成功反馈
      await Promise.all([
        page.waitForResponse(
          (res) => res.url().includes("/api/library/scan") && res.request().method() === "POST",
        ),
        page.getByTestId("action-calibrate").click(),
      ]);
      await expect(appToast(page)).toBeVisible();
      await page.mouse.move(640, 400);

      // ⑤ 兜底「重建搜索索引」（Popconfirm 语义沿用）成功反馈
      await page.getByTestId("action-rebuild-index").click();
      const rebuildPopconfirm = page.locator(".ant-popover").filter({
        hasText: "确认重建本地搜索索引？",
      });
      await expect(rebuildPopconfirm).toBeVisible();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes("/api/library/rebuild-index") && res.request().method() === "POST",
        ),
        rebuildPopconfirm.getByRole("button", { name: /重\s*建/ }).click(),
      ]);
      await expect(appToast(page)).toBeVisible();

      // ⑥ 顶栏保持退役态（统一流水与兜底动作唯一收口在设置页）+ API 流水合并核对
      await expectSyncIconRetired(page);
      const auditLogs = await fetchIsolatedJson(
        stack,
        "/api/audit/logs?limit=100&category=all",
        AuditLogsResponseSchema.parse,
      );
      const categories = new Set(auditLogs.items.map((i) => i.category));
      expect(categories.has("sync")).toBe(true);
      expect(categories.has("llm_call")).toBe(true);
    } finally {
      await stack.stop();
      await mock.stop();
    }
  });

  // -------------------------------------------------------------------------
  // 【QA P0 缺陷闭环记录】AC-R7-07 全出口守卫曾因 `App.tsx` 在自身组件体调用
  // `useUnsavedExitGuard()`（`AntApp.useApp()` 位于 `<AntApp>` 上下文之外）抛
  // `modal.confirm is not a function`，脏态出口被静默吞掉。Web 已按「App 主题壳 +
  // AntApp 内层 AppWorkspace」修复（上下文消费者下沉），17b 脏态守卫用例随之解封。
  // -------------------------------------------------------------------------
  test("17. AC-R7-07 防串态（17a 可执行）：B 表单为 B 数据、保存 B 磁盘互不污染、beforeunload 守卫与脏改零落盘 (AC-R7-07 / ADR-054)", async ({
    page,
  }) => {
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({});
    try {
      // 播种已确认概念 A / B 与 A→B 关系（走既有 Command API 接缝）
      const createdA = await createConceptViaApi(stack.apiBaseUrl, {
        name: "概念甲源",
        summary: "甲源的原始简介，用于防串态基线比对。",
        key_points: ["甲源要点一"],
      });
      const createdB = await createConceptViaApi(stack.apiBaseUrl, {
        name: "概念乙目标",
        summary: "乙目标的原始简介，用于防串态基线比对。",
        key_points: ["乙目标要点一"],
      });
      const idA = createdA.concept.id;
      const idB = createdB.concept.id;
      const pathA = path.join(stack.vault.dir, createdA.concept.note_path);
      const pathB = path.join(stack.vault.dir, createdB.concept.note_path);
      const summaryA = createdA.concept.summary;
      const summaryB = createdB.concept.summary;
      await fetchIsolatedJson(stack, "/api/relations", CreateRelationResponseSchema.parse, {
        method: "POST",
        body: {
          source_id: idA,
          target_id: idB,
          relation_type: "DEPENDS_ON",
          rationale: "防串态用例的关系链路（隔离临时库夹具）。",
        },
      });

      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
      await navigateToView(page, "概念库");
      const certifiedTab = page
        .getByRole("tab", { name: /已确认/ })
        .or(page.getByRole("button", { name: /已确认/ }))
        .first();
      await expect(certifiedTab).toBeVisible();
      await certifiedTab.click();

      // ③ B 详情：按概念 ID 彻底隔离（App 以 key={conceptId} 挂载详情）——编辑表单必须是 B 的数据
      await page.getByText("概念乙目标").first().click();
      await expect(page).toHaveURL(new RegExp(`#/concepts/${idB}`));
      await expect(page.getByTestId("certified-concept-detail")).toBeVisible();
      await page.getByTestId("btn-edit-concept").click();
      await expect(page.locator('[data-mode="edit"]').first()).toBeVisible();
      const bSummaryInput = summaryInput(page);
      await expect(bSummaryInput).toHaveValue(summaryB);

      // ④ 保存 B：B 的修改只写 B；磁盘 A/B 互不污染
      const dirtyMarkerB = `（B 保存修改标记 ${Date.now()}）`;
      await bSummaryInput.fill(`${summaryB}${dirtyMarkerB}`);
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(apiPathHelpers.conceptById(idB)) &&
            res.request().method() === "PATCH",
        ),
        page.getByTestId("btn-save-concept").click(),
      ]);
      await expect(appToast(page)).toBeVisible();

      const diskA = fs.readFileSync(pathA, "utf8");
      const diskB = fs.readFileSync(pathB, "utf8");
      expect(diskA.includes(summaryA)).toBe(true);
      expect(diskA.includes(dirtyMarkerB)).toBe(false);
      expect(diskB.includes(summaryB)).toBe(true);
      expect(diskB.includes(dirtyMarkerB)).toBe(true);

      // API 复核：A 详情保持原简介（B 的保存零外溢）
      const detailA = await fetchIsolatedJson(
        stack,
        apiPathHelpers.conceptById(idA),
        (raw: unknown) => raw as { concept: { summary: string } },
      );
      expect(detailA.concept.summary).toBe(summaryA);

      // ⑥ beforeunload：脏态跨源导航必须触发浏览器级守卫（window 级 preventDefault）。
      // 校准注：`page.close({runBeforeUnload:true})` 在本环境不回放对话框事件（原生处理器
      // 对照实验同样不触发），故用「真实跨源导航 + 非/脏双态对照」验证应用守卫真实生效。
      // 该通道依赖组件级脏会话注册，不经 App 体 guardRoute，不受上述缺陷影响。
      const beforeUnloadDialogs: string[] = [];
      page.on("dialog", (dialog) => {
        beforeUnloadDialogs.push(dialog.type());
        void dialog.accept();
      });
      // 跨源目标用隔离 API 服务（独立端口 = 真实跨源且可达，避免不可达端口残留 chrome-error 页）
      // 6a 非脏态对照：跨源导航 0 弹窗（守卫对干净会话零打扰）
      await page.goto(`${stack.webBaseUrl}#/concepts/${idA}`, { waitUntil: "networkidle" });
      await page.goto(`${stack.apiBaseUrl}/`, { timeout: 5_000 });
      expect(beforeUnloadDialogs).toEqual([]);

      // 6b 脏态：编辑 A 留下未保存修改后跨源导航必须弹 beforeunload
      await page.goto(`${stack.webBaseUrl}#/concepts/${idA}`, { waitUntil: "networkidle" });
      await page.getByTestId("btn-edit-concept").click();
      const dirtyMarkerA = `（A 未保存脏改动标记 ${Date.now()}）`;
      await summaryInput(page).fill(`${summaryA}${dirtyMarkerA}`);
      await page.goto(`${stack.apiBaseUrl}/`, { timeout: 5_000 });
      expect(beforeUnloadDialogs).toContain("beforeunload");

      // ⑦ 收尾核对：脏改动未保存即离开页面，严禁落盘
      const diskAFinal = fs.readFileSync(pathA, "utf8");
      expect(diskAFinal.includes(dirtyMarkerA)).toBe(false);
      expect(diskAFinal.includes(summaryA)).toBe(true);
    } finally {
      await stack.stop();
    }
  });

  test("17b. AC-R7-07 防串态（17b）：A 编辑脏态经关系切 B 不串态、侧导航守卫取消留守/确认放行（AC-R7-07 / ADR-054）", async ({
    page,
  }) => {
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({});
    try {
      const createdA = await createConceptViaApi(stack.apiBaseUrl, {
        name: "概念甲源",
        summary: "甲源的原始简介，用于防串态基线比对。",
        key_points: ["甲源要点一"],
      });
      const createdB = await createConceptViaApi(stack.apiBaseUrl, {
        name: "概念乙目标",
        summary: "乙目标的原始简介，用于防串态基线比对。",
        key_points: ["乙目标要点一"],
      });
      const idA = createdA.concept.id;
      const idB = createdB.concept.id;
      const pathA = path.join(stack.vault.dir, createdA.concept.note_path);
      const summaryA = createdA.concept.summary;
      const summaryB = createdB.concept.summary;
      await fetchIsolatedJson(stack, "/api/relations", CreateRelationResponseSchema.parse, {
        method: "POST",
        body: {
          source_id: idA,
          target_id: idB,
          relation_type: "DEPENDS_ON",
          rationale: "防串态用例的关系链路（隔离临时库夹具）。",
        },
      });

      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
      await navigateToView(page, "概念库");
      const certifiedTab = page
        .getByRole("tab", { name: /已确认/ })
        .or(page.getByRole("button", { name: /已确认/ }))
        .first();
      await expect(certifiedTab).toBeVisible();
      await certifiedTab.click();
      await page.getByText("概念甲源").first().click();
      await expect(page).toHaveURL(new RegExp(`#/concepts/${idA}`));
      await expect(page.locator('[data-mode="read"]').first()).toBeVisible();

      // ① A 进入表单态并留下未保存脏修改
      const dirtyMarkerA = `（A 未保存脏改动标记 ${Date.now()}）`;
      await page.getByTestId("btn-edit-concept").click();
      await expect(page.locator('[data-mode="edit"]').first()).toBeVisible();
      await summaryInput(page).fill(`${summaryA}${dirtyMarkerA}`);

      // ② 经「关联关系框」peer 链接切到 B：未保存守卫弹确认（标题「存在未保存的修改」），确认离开
      const relationItem = page
        .getByTestId("concept-relation-item")
        .filter({ hasText: "概念乙目标" });
      await expect(relationItem).toBeVisible();
      await relationItem.getByRole("button", { name: "概念乙目标" }).click();
      const leaveGuard = page.locator(".ant-modal-confirm").filter({ hasText: "存在未保存的修改" });
      await expect(leaveGuard).toBeVisible();
      // 守卫文案逐项列出将丢失的修改（脏会话 subject = 概念「概念甲源」的未保存编辑内容）
      await expect(leaveGuard).toContainText("概念甲源");
      await leaveGuard.getByRole("button", { name: "放弃修改并离开" }).click();

      // ③ B 详情：key={conceptId} 彻底重建——编辑表单必须是 B 的数据，A 脏改零串入
      await expect(page).toHaveURL(new RegExp(`#/concepts/${idB}`));
      await expect(page.getByTestId("certified-concept-detail")).toBeVisible();
      await page.getByTestId("btn-edit-concept").click();
      await expect(page.locator('[data-mode="edit"]').first()).toBeVisible();
      const bSummaryInput = summaryInput(page);
      await expect(bSummaryInput).toHaveValue(summaryB);
      const editFormText = await page.locator('[data-mode="edit"]').first().innerText();
      expect(editFormText.includes(dirtyMarkerA)).toBe(false);

      // ⑤ 未保存守卫出口（侧导航切换弹确认）：取消留守 / 确认放行
      await navigateToView(page, "概念库");
      const certifiedTabAgain = page
        .getByRole("tab", { name: /已确认/ })
        .or(page.getByRole("button", { name: /已确认/ }))
        .first();
      await certifiedTabAgain.click();
      await page.getByText("概念甲源").first().click();
      await page.getByTestId("btn-edit-concept").click();
      await summaryInput(page).fill(`${summaryA}${dirtyMarkerA}`);

      const navRail = page.getByTestId("nav-rail");
      const conceptsItem = navRail.getByRole("menuitem", { name: "概念库" });
      if (!(await conceptsItem.isVisible())) {
        await navRail.hover();
      }
      await conceptsItem.click();
      const navGuard = page.locator(".ant-modal-confirm").filter({ hasText: "存在未保存的修改" });
      await expect(navGuard).toBeVisible();
      // 取消（留在本页继续编辑）→ 留在 A 的编辑态（修改不丢）
      await navGuard.getByRole("button", { name: "留在本页继续编辑" }).click();
      await expect(page.locator('[data-mode="edit"]').first()).toBeVisible();
      // 再次切换 → 确认离开（放弃修改并离开）→ 回到概念库列表
      if (!(await conceptsItem.isVisible())) {
        await navRail.hover();
      }
      await conceptsItem.click();
      await expect(navGuard).toBeVisible();
      await navGuard.getByRole("button", { name: "放弃修改并离开" }).click();
      await expect(page).toHaveURL(/#\/concepts\/?($|\?)/);

      // 收尾：确认放弃的脏改动严禁落盘
      const diskAFinal = fs.readFileSync(pathA, "utf8");
      expect(diskAFinal.includes(dirtyMarkerA)).toBe(false);
      expect(diskAFinal.includes(summaryA)).toBe(true);
    } finally {
      await stack.stop();
    }
  });
});
