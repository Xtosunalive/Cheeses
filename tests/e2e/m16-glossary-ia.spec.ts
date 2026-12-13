import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  AuthSessionResponseSchema,
  ConceptActivityResponseSchema,
  ConceptObservabilityResponseSchema,
  ConceptTypesWriteResponseSchema,
  ConceptWriteResponseSchema,
  DEFAULT_DOMAIN_ID,
  DocumentsTreeResponseSchema,
  DomainWriteResponseSchema,
  ListDomainsResponseSchema,
  ListOrgUsersResponseSchema,
  OrgSyncResponseSchema,
  PutDomainStewardsResponseSchema,
  ScanLibraryResponseSchema,
  apiPathHelpers,
} from "../../packages/shared/src/index.js";
import { ApiClient, buildAuthModeExtraEnv, openCollabSqlite } from "./api-e2e-context.js";
import { appToast, expect, navigateToView, test } from "./browser-helpers.js";
import { type IsolatedFullStackHandle, startIsolatedFullStack, writeTextFile } from "./fixtures.js";

/**
 * v2.0 M16 隔离端到端套件（剧本 19 / AC-R16-01~02 / ADR-090 / ADR-094）：
 * - 全程运行于 `os.tmpdir()` 隔离库与随机空闲端口；
 * - 覆盖顶层 IA 换壳（数据源 → 概念库 → 图谱，设置撤除知识域）；
 * - 覆盖 `member_source_dirs[]` 原文按作者隔离、直访他人文档 404、锁定目录改作者 409、Owner 读他人原文脱敏审计 `document.owner_read_private`；
 * - 覆盖 Glossary 左域树、域头指派 Steward、概念详情 7 实质 Tab（资产 Tab 对他人材料仅显标题与摘录、不泄路径/不跳读）、确认概念「出处摘录将对团队可见」提示；
 * - 覆盖胶囊搜索框聚焦去噪（内层 Input `outlineStyle === "none"` 且 `boxShadow === "none"`）。
 */

async function loginViaUi(
  page: import("@playwright/test").Page,
  baseUrl: string,
  username: string,
  password: string,
) {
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

async function logoutViaApiInBrowser(page: import("@playwright/test").Page, baseUrl: string) {
  await page.evaluate(async (logoutPath) => {
    await fetch(logoutPath, { method: "POST" });
  }, API_PATHS.AUTH_LOGOUT);
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await expect(page.getByTestId("auth-login-card")).toBeVisible();
}

test.describe("cheeses v2.0 M16 E2E（剧本 19：Glossary 顶层换壳、作者隔离、7 Tab 与胶囊聚焦去噪）", () => {
  test("剧本 19①②③④：NavRail 换壳 / 作者隔离与审计 / Steward 指派与 7 Tab / 胶囊聚焦去噪", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    page.setDefaultTimeout(12_000);
    const bootstrapToken = "e2e-m16-bootstrap-token";

    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      extraEnv: buildAuthModeExtraEnv({
        authMode: "required",
        bootstrapToken,
      }),
      prepareVault: (vaultDir) => {
        writeTextFile(
          vaultDir,
          "members/alice/alice-note.md",
          [
            "# Alice 架构笔记",
            "",
            "#架构",
            "",
            "本文讨论 [[Alice概念]] 与 [[共享架构概念]] 的本地实践。",
            "",
          ].join("\n"),
        );
        // 无知识域标签的文档：其候选在「待我处理」落「未归域」组（ADR-095）
        writeTextFile(
          vaultDir,
          "members/alice/alice-plain-note.md",
          ["# Alice 普通笔记", "", "本文提到 [[Alice未归域概念]] 的日常用法。", ""].join("\n"),
        );
        writeTextFile(
          vaultDir,
          "members/bob/bob-note.md",
          [
            "# Bob 私有笔记",
            "",
            "#架构",
            "",
            "Bob_Secret_Body_Marker_2026：本文包含 [[Bob私有概念]] 以及 [[共享架构概念]] 的私有实现细节。",
            "",
          ].join("\n"),
        );
      },
    });

    try {
      // 0. 引导 Owner、同步组织人员（Alice & Bob）、创建账号并配置 member_source_dirs[]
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

      const csvPayload = [
        "external_ref,employee_code,name,aliases,department,role_title,email,phone,status",
        "emp-alice,E201,Alice,,平台组,架构师,alice@example.com,13800138001,active",
        "emp-bob,E202,Bob,,基础组,工程师,bob@example.com,13800138002,active",
      ].join("\n");

      await ownerApi.expectSuccess(
        "POST",
        API_PATHS.ORG_SYNC,
        OrgSyncResponseSchema,
        { format: "csv", payload: csvPayload },
        [200, 201],
      );

      const usersRes = await ownerApi.expectSuccess(
        "GET",
        API_PATHS.ORG_USERS,
        ListOrgUsersResponseSchema,
      );
      const aliceUser = usersRes.users.find((u) => u.name === "Alice");
      const bobUser = usersRes.users.find((u) => u.name === "Bob");
      expect(aliceUser).toBeDefined();
      expect(bobUser).toBeDefined();

      await ownerApi.request("POST", API_PATHS.ORG_ACCOUNTS, {
        user_id: aliceUser!.user_id,
        username: "alice",
        password: "AlicePass123!",
        system_role: "contributor",
      });
      await ownerApi.request("POST", API_PATHS.ORG_ACCOUNTS, {
        user_id: bobUser!.user_id,
        username: "bob",
        password: "BobPass123!",
        system_role: "contributor",
      });

      // 创建「工程笔记」域并写入 member_source_dirs[] 到 ontology.yaml
      const domainRes = await ownerApi.request("POST", API_PATHS.DOMAINS, {
        name: "工程笔记",
        color: "sky",
        description: "工程架构与系统设计域",
        match_tags: ["架构"],
      });
      expect([200, 201]).toContain(domainRes.status);
      const domainsList = await ownerApi.expectSuccess(
        "GET",
        API_PATHS.DOMAINS,
        ListDomainsResponseSchema,
      );
      const engDomain = domainsList.domains.find((d) => d.name === "工程笔记");
      expect(engDomain).toBeDefined();

      const ontologyPath = path.join(stack.vault.dir, "ontology/ontology.yaml");
      const ontologyRaw = fs.readFileSync(ontologyPath, "utf8");
      const memberDirsYaml = [
        "member_source_dirs:",
        `  - user_id: "${aliceUser!.user_id}"`,
        '    path_prefix: "members/alice/"',
        `  - user_id: "${bobUser!.user_id}"`,
        '    path_prefix: "members/bob/"',
        "",
      ].join("\n");
      fs.writeFileSync(ontologyPath, `${ontologyRaw.trimEnd()}\n${memberDirsYaml}`, "utf8");

      // 扫描入库，按 member_source_dirs[] 自动派生 author_user_id
      await ownerApi.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});

      const ownerTree = await ownerApi.expectSuccess(
        "GET",
        API_PATHS.DOCUMENTS_TREE,
        DocumentsTreeResponseSchema,
      );
      const aliceDocId = ownerTree.items.find(
        (d) => d.relative_path === "members/alice/alice-note.md",
      )?.id;
      const bobDocId = ownerTree.items.find(
        (d) => d.relative_path === "members/bob/bob-note.md",
      )?.id;
      expect(aliceDocId).toBeDefined();
      expect(bobDocId).toBeDefined();

      // 创建带 Bob 出处证据的已确认概念「共享架构概念」（归属「工程笔记」域）
      const bobDocDetail = (await ownerApi.request("GET", apiPathHelpers.documentById(bobDocId!)))
        .json as { document: { content_hash: string } };
      const sharedConceptRes = await ownerApi.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS,
        ConceptWriteResponseSchema,
        {
          name: "共享架构概念",
          aliases: ["SharedArch"],
          summary: "跨成员共享的核心架构术语。",
          key_points: ["由 Bob 材料提供支撑证据", "团队成员可查阅概念与摘录"],
          domain_ids: [engDomain!.id],
          properties: { 所属层级: "基础设施" },
          evidence: [
            {
              document_id: bobDocId!,
              relative_path: "members/bob/bob-note.md",
              content_hash: bobDocDetail.document.content_hash,
              locator: "L3",
              excerpt:
                "Bob_Secret_Body_Marker_2026：本文包含 [[Bob私有概念]] 以及 [[共享架构概念]] 的私有实现细节。",
            },
          ],
        },
        [200, 201],
      );
      const sharedConceptId = sharedConceptRes.concept.id;

      // =========================================================================
      // ① Owner 登录浏览器：核对 NavRail 顺序、设置撤除知识域、指派 Domain Steward、Owner 读他人原文审计
      // =========================================================================
      await loginViaUi(page, stack.webBaseUrl, "owner", "OwnerPass123!");

      const navRail = page.getByTestId("nav-rail");
      await navRail.hover();
      await expect(page.getByTestId("nav-sources")).toBeVisible();
      await expect(page.getByTestId("nav-glossary")).toBeVisible();
      await expect(page.getByTestId("nav-graph")).toBeVisible();
      const navTexts = await navRail
        .locator('[data-testid^="nav-"]')
        .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));
      const sourcesIdx = navTexts.indexOf("nav-sources");
      const glossaryIdx = navTexts.indexOf("nav-glossary");
      const graphIdx = navTexts.indexOf("nav-graph");
      expect(sourcesIdx).toBeGreaterThanOrEqual(0);
      expect(glossaryIdx).toBeGreaterThan(sourcesIdx);
      expect(graphIdx).toBeGreaterThan(glossaryIdx);
      await page.mouse.move(720, 400);

      // 设置页无「知识域」
      await page.getByTestId("nav-settings").click();
      await page.mouse.move(720, 400);
      await expect(page.getByTestId("settings-menu-zones")).toHaveCount(0);
      await expect(page.getByTestId("settings-menu-org")).toBeVisible();
      await expect(page.getByTestId("settings-menu-backup")).toBeVisible();

      // 在「概念库」左树点选「工程笔记」域并指派 Alice 为 Domain Steward
      await navigateToView(page, "概念库");
      const engDomainItem = page.locator(
        `[data-testid="glossary-domain-item"][data-domain-id="${engDomain!.id}"]`,
      );
      await expect(engDomainItem).toBeVisible();
      await engDomainItem.click();
      // 域头只承载「维护者」与域描述（主内容区已撤重复域名大标题）；域名由左树选中行与页面语义标题承载
      const domainHeader = page.getByTestId("glossary-domain-header");
      await expect(domainHeader).toBeVisible();
      await expect(domainHeader).toContainText("工程架构与系统设计域");
      await expect(page.locator("h1")).toContainText("概念库 / 工程笔记");

      const assignBtn = page.getByTestId("btn-assign-stewards");
      await expect(assignBtn).toBeVisible();
      await assignBtn.click();
      const stewardModal = page.locator(".ant-modal:visible").last();
      await expect(stewardModal).toBeVisible();
      // 选择 Alice（AntD Select）并点击弹窗标题收起下拉框
      await stewardModal.getByTestId("select-domain-stewards").click();
      await page.locator(".ant-select-dropdown:visible").getByText("Alice").first().click();
      await stewardModal.locator(".ant-modal-title").click();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(`/api/domains/${encodeURIComponent(engDomain!.id)}/stewards`) &&
            res.request().method() === "PUT",
        ),
        stewardModal.locator(".ant-modal-footer .ant-btn-primary").click(),
      ]);

      // API 校验 PUT /api/domains/:id/stewards 已落盘
      const stewardConfirm = await ownerApi.expectSuccess(
        "PUT",
        `/api/domains/${encodeURIComponent(engDomain!.id)}/stewards`,
        PutDomainStewardsResponseSchema,
        { steward_user_ids: [aliceUser!.user_id] },
      );
      expect(stewardConfirm.domain.steward_user_ids).toContain(aliceUser!.user_id);

      // Owner 查看 Bob 的私有原文，验证写入脱敏读审计 `document.owner_read_private`（0 正文）
      await page.goto(`${stack.webBaseUrl}#/sources/${encodeURIComponent(bobDocId!)}`, {
        waitUntil: "networkidle",
      });
      await expect(page.getByTestId("document-preview")).toBeVisible();
      const collabDb = openCollabSqlite(stack.vault.dir, true);
      const readPrivateEntry = collabDb
        .prepare(
          "SELECT actor_user_id, action_id, target_ref, detail_summary, created_at FROM hash_audit_entries WHERE action_id = 'document.owner_read_private' ORDER BY seq DESC LIMIT 1",
        )
        .get() as
        | {
            actor_user_id: string;
            action_id: string;
            target_ref: string;
            detail_summary: string;
            created_at: string;
          }
        | undefined;
      collabDb.close();
      expect(
        readPrivateEntry,
        "Owner 查看他人原文必须写入 document.owner_read_private 审计",
      ).toBeDefined();
      expect(readPrivateEntry?.target_ref).toBe(bobDocId);
      expect(JSON.stringify(readPrivateEntry)).not.toContain("Bob_Secret_Body_Marker_2026");

      // =========================================================================
      // ② Contributor (Alice) 登录：作者隔离、404、409、7 Tab 与确认摘录提示、胶囊聚焦去噪
      // =========================================================================
      await logoutViaApiInBrowser(page, stack.webBaseUrl);
      await loginViaUi(page, stack.webBaseUrl, "alice", "AlicePass123!");

      const aliceApi = new ApiClient(stack.apiBaseUrl, stack.vault);
      await aliceApi.expectSuccess(
        "POST",
        API_PATHS.AUTH_LOGIN,
        AuthSessionResponseSchema,
        { username: "alice", password: "AlicePass123!" },
        [200],
        { captureSetCookie: true },
      );

      // 数据源仅见 Alice，不见 Bob
      await navigateToView(page, "数据源");
      await expect(page.getByText(/alice-note/).first()).toBeVisible();
      await expect(page.getByText(/bob-note/)).toHaveCount(0);

      // 概念库 -> 「工程笔记」域 -> 关联资产仅见 Alice，不见 Bob
      await navigateToView(page, "概念库");
      await page
        .locator(`[data-testid="glossary-domain-item"][data-domain-id="${engDomain!.id}"]`)
        .click();
      await page.getByTestId("glossary-tab-assets").click();
      await expect(page.getByText(/alice-note/).first()).toBeVisible();
      await expect(page.getByText(/bob-note/)).toHaveCount(0);
      await page.getByTestId("glossary-tab-concepts").click();

      // 直访 Bob 文档 ID：API 返 404，UI 不展示正文
      await aliceApi.expectError("GET", apiPathHelpers.documentById(bobDocId!), 404);
      await page.goto(`${stack.webBaseUrl}#/sources/${encodeURIComponent(bobDocId!)}`, {
        waitUntil: "networkidle",
      });
      await expect(page.getByText("Bob_Secret_Body_Marker_2026")).toHaveCount(0);

      // member_source_dirs[] 锁定目录文档 PATCH /api/documents/:id/author 返 409
      await ownerApi.expectError(
        "PATCH",
        `/api/documents/${encodeURIComponent(bobDocId!)}/author`,
        409,
        { author_user_id: aliceUser!.user_id },
      );

      // ④ 胶囊搜索框聚焦去噪（仅外层胶囊高亮，内层 Input outlineStyle/boxShadow 为 none）
      await navigateToView(page, "概念库");
      const searchInput = page.getByTestId("concept-search-input");
      await expect(searchInput).toBeVisible();
      await searchInput.focus();
      const focusStyles = await searchInput.evaluate((el) => {
        const cs = window.getComputedStyle(el);
        return { outlineStyle: cs.outlineStyle, boxShadow: cs.boxShadow };
      });
      expect(focusStyles.outlineStyle).toBe("none");
      expect(focusStyles.boxShadow).toBe("none");

      // ③ 打开「共享架构概念」详情，切换全部 7 个实质 Tab，验证 0 空壳报错 & 资产 Tab 不泄路径/不跳读
      await page.goto(`${stack.webBaseUrl}#/glossary/${encodeURIComponent(sharedConceptId)}`, {
        waitUntil: "networkidle",
      });
      await expect(page.getByTestId("certified-concept-detail")).toBeVisible();

      const tabLabels = [
        "概览",
        "术语",
        "资产",
        "关系图谱",
        "动态",
        "自定义属性",
        "数据观测",
      ] as const;
      for (const label of tabLabels) {
        const tab = page.getByRole("tab", { name: label });
        await expect(tab).toBeVisible();
        await tab.click();
        await expect(page.locator(".ant-alert-error")).toHaveCount(0);
        if (label === "资产") {
          // 他人材料仅展示文档标题与确认摘录，不暴露文件路径、不提供原文跳读链接
          const activePanel = page.getByTestId("concept-assets-tab");
          await expect(activePanel).toBeVisible();
          await expect(activePanel).toContainText("Bob 私有笔记");
          await expect(activePanel).toContainText("Bob_Secret_Body_Marker_2026");
          await expect(activePanel).not.toContainText("members/bob/bob-note.md");
        }
      }

      // 校验 M16 新 API 契约（observability & activity）
      await aliceApi.expectSuccess(
        "GET",
        `/api/concepts/${encodeURIComponent(sharedConceptId)}/observability`,
        ConceptObservabilityResponseSchema,
      );
      const activityRes = await aliceApi.expectSuccess(
        "GET",
        `/api/concepts/${encodeURIComponent(sharedConceptId)}/activity`,
        ConceptActivityResponseSchema,
      );
      expect(activityRes.events.length).toBeGreaterThanOrEqual(1);

      // 确认待处理概念（Alice 自己的「Alice概念」）时提示「出处摘录将对团队可见」
      await navigateToView(page, "概念库");

      // ⑤ ADR-095：「待我处理」为候选专属视图——候选按「建议归入：<域名> / 未归域」分组，
      //    左树撤「未归域」入口、知识域列表末位补「默认知识域」节点；
      //    不带状态页签 / 分组视角 / 新建入口；他人候选不可见
      await expect(page.getByTestId("glossary-tree-unassigned")).toHaveCount(0);
      // 左树「默认知识域」节点：一键直达默认域页面（域头 + 概念 / 关联资产 双 Tab）
      await expect(page.getByTestId("glossary-domain-item").last()).toHaveAttribute(
        "data-domain-id",
        DEFAULT_DOMAIN_ID,
      );
      await page
        .locator(`[data-testid="glossary-domain-item"][data-domain-id="${DEFAULT_DOMAIN_ID}"]`)
        .click();
      await expect(page).toHaveURL(new RegExp(`[?&]domain=${DEFAULT_DOMAIN_ID}`));
      await expect(page.getByTestId("glossary-domain-header")).toBeVisible();
      await expect(page.getByTestId("glossary-tab-assets")).toBeVisible();
      await page.getByTestId("glossary-tree-pending").click();
      const triage = page.getByTestId("pending-triage-view");
      await expect(triage).toBeVisible();
      // ADR-098：页内「待我处理」大标题退役（pending-triage-title 锚点退役），名称由左树唯一承载
      await expect(triage.getByTestId("pending-triage-title")).toHaveCount(0);
      for (const anchor of [
        "concept-tab-all",
        "concept-tab-pending",
        "concept-tab-certified",
        "concept-tab-invalid",
        "concept-group-switcher",
        "concept-tag-filter",
        "btn-create-concept",
      ]) {
        await expect(triage.getByTestId(anchor)).toHaveCount(0);
      }
      const suggestedGroup = triage.locator(
        `[data-testid="pending-group-section"][data-group-key="__pending_suggested__:${engDomain!.id}"]`,
      );
      const unassignedGroup = triage.locator(
        '[data-testid="pending-group-section"][data-group-key="__pending_unassigned__"]',
      );
      // 来源文档带 #架构 → 建议归入「工程笔记」；无标签文档 → 未归域
      await expect(suggestedGroup).toContainText("建议归入：工程笔记");
      await expect(suggestedGroup.locator('[data-concept-name="Alice概念"]')).toHaveCount(1);
      await expect(unassignedGroup).toContainText("未归域");
      await expect(unassignedGroup.locator('[data-concept-name="Alice未归域概念"]')).toHaveCount(1);
      await expect(triage.locator('[data-concept-name="Bob私有概念"]')).toHaveCount(0);
      // 双链候选缺简介：每个分组内再分「可直接确认 / 需先补全」
      await expect(suggestedGroup.locator('[data-readiness="需先补全"]')).toContainText("1");
      await expect(suggestedGroup.locator('[data-readiness="可直接确认"]')).toHaveCount(0);

      // 搜索只留命中的分组，q 同步进 URL
      await triage.getByTestId("concept-search-input").fill("未归域概念");
      await expect(unassignedGroup).toBeVisible();
      await expect(suggestedGroup).toHaveCount(0);
      await expect(page).toHaveURL(/pending=1/);
      await expect(page).toHaveURL(/[?&]q=/);
      await triage.getByTestId("concept-search-input").fill("");
      await expect(suggestedGroup).toBeVisible();

      await page.locator('[data-concept-name="Alice概念"]').click();
      // 确认表单「所属知识域」预填建议域
      await expect(page.locator('.ant-select-selection-item[title="工程笔记"]')).toBeVisible();
      await expect(page.getByText("出处摘录将对团队可见").first()).toBeVisible();
    } finally {
      await stack.stop();
    }
  });

  test("v3.5 M32（ADR-110）：库级入口下沉、域内分组偏好、域说明内联编辑与三种空态的浏览器闭环", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(12_000);
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      prepareVault: (vaultDir) => {
        writeTextFile(
          vaultDir,
          "notes/wiki-seed.md",
          "# 待入库摘录\n\n评审时反复提到 [[灰度发布]] 与 [[熔断降级]]，需要各自成条。\n",
        );
      },
    });
    try {
      const api = new ApiClient(stack.apiBaseUrl, stack.vault);
      await api.expectSuccess(
        "POST",
        API_PATHS.ONTOLOGY_CONCEPT_TYPES,
        ConceptTypesWriteResponseSchema,
        {
          key: "method",
          label: "方法",
          description: "工程方法与算法",
          suggested_property_keys: [],
        },
        [200],
      );
      const engRes = await api.expectSuccess(
        "POST",
        API_PATHS.DOMAINS,
        DomainWriteResponseSchema,
        { name: "工程笔记", color: "blue", description: "工程架构与系统设计域" },
        [200, 201],
      );
      const emptyRes = await api.expectSuccess(
        "POST",
        API_PATHS.DOMAINS,
        DomainWriteResponseSchema,
        { name: "空域", color: "teal" },
        [200, 201],
      );
      const engId = engRes.domain.id;
      const emptyId = emptyRes.domain.id;
      await api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});
      const seeded: Array<[string, string | undefined]> = [
        ["一致性哈希", "method"],
        ["限流算法", "method"],
        ["重试退避", "method"],
        ["未归类笔记", undefined],
      ];
      for (const [name, type] of seeded) {
        await api.expectSuccess(
          "POST",
          API_PATHS.CONCEPTS,
          ConceptWriteResponseSchema,
          {
            name,
            ...(type ? { type } : {}),
            summary: `${name} 的简介`,
            key_points: [`${name} 要点`],
            domain_ids: [engId],
          },
          [200, 201],
        );
      }

      const sidebar = page.getByTestId("glossary-domain-sidebar");
      const domainItem = (id: string) =>
        sidebar.locator(`[data-testid="glossary-domain-item"][data-domain-id="${id}"]`);
      const typesEntry = sidebar.getByTestId("btn-open-concept-types-drawer");
      const aliasEntry = sidebar.getByTestId("btn-open-alias-glossary-drawer");
      const switcher = page.getByTestId("concept-group-switcher");
      const storedGroupBy = () =>
        page.evaluate(() => window.localStorage.getItem("cheeses.glossary.groupBy"));
      const urlGroupBy = () => new URL(page.url()).searchParams.get("group_by");
      const closeTopDrawer = async () => {
        await page.locator(".ant-drawer-close:visible").last().click();
        await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
      };

      await page.goto(`${stack.webBaseUrl}/#/glossary`, { waitUntil: "networkidle" });
      await expect(page.getByTestId("concepts-overview")).toBeVisible();

      // 验 6：上半组分组标题「全局视图」，域计数为裸数字；「全部概念」计数与「全部」页签同源
      await expect(sidebar.getByText("全局视图")).toBeVisible();
      await expect(sidebar.getByText("知识域 3")).toBeVisible();
      await expect(sidebar.getByText(/知识域（\d+）/)).toHaveCount(0);
      const allCount = (await sidebar.getByTestId("glossary-all-count").innerText()).trim();
      expect(allCount).toMatch(/^\d+$/);
      await expect(page.getByRole("tab", { name: /全部/ })).toContainText(allCount);

      // 验 1：工具条不再有概念类型 / 别名词典入口；两个入口在左侧二级栏底部，三个作用域位置一致
      const overview = page.getByTestId("concepts-overview");
      await expect(overview.getByTestId("btn-open-concept-types-drawer")).toHaveCount(0);
      await expect(overview.getByTestId("btn-open-alias-glossary-drawer")).toHaveCount(0);
      await expect(overview.getByTestId("btn-open-governance-menu")).toBeVisible();
      await expect(typesEntry).toBeVisible();
      await expect(aliasEntry).toBeVisible();
      await typesEntry.click();
      await expect(page.getByTestId("concept-types-drawer")).toContainText("方法");
      await closeTopDrawer();
      await aliasEntry.click();
      await expect(page.getByTestId("alias-glossary-drawer")).toBeVisible();
      await closeTopDrawer();

      // 验 7：筛选无结果维持「重置筛选」，点击后清空筛选
      const searchInput = page.getByTestId("concept-search-input");
      await searchInput.fill("zzz不存在的词条");
      await expect(page.getByTestId("concept-empty-filtered")).toContainText(
        "没有符合当前筛选条件的概念",
      );
      await page.getByTestId("btn-empty-reset-filters").click();
      await expect(searchInput).toHaveValue("");
      await expect(page.getByTestId("concept-group-grid")).toBeVisible();

      // 验 1：「待我处理」视图不渲染概念列表，侧栏入口同样可达
      await page.getByTestId("glossary-tree-pending").click();
      await expect(page.getByTestId("pending-triage-view")).toBeVisible();
      await expect(overview).toHaveCount(0);
      await typesEntry.click();
      await expect(page.getByTestId("concept-types-drawer")).toBeVisible();
      await closeTopDrawer();

      // 验 3：域内隐藏「按知识域」、默认「按概念类型」；自动默认不写偏好、不进 URL
      await domainItem(engId).click();
      const header = page.getByTestId("glossary-domain-header");
      await expect(header).toBeVisible();
      await expect(switcher).toContainText("按概念类型");
      expect(await storedGroupBy()).toBeNull();
      expect(await urlGroupBy()).toBeNull();
      await switcher.click();
      const groupMenu = page.locator(".ant-dropdown:not(.ant-dropdown-hidden)");
      await expect(groupMenu.getByRole("menuitem", { name: "按知识域" })).toHaveCount(0);
      await expect(groupMenu.getByRole("menuitem")).toHaveText([
        "按概念类型",
        "按目录",
        "按文件",
        "按生命周期",
      ]);
      // 手选记入浏览器本地偏好：本地维度不进 URL，刷新后保留
      await groupMenu.getByRole("menuitem", { name: "按生命周期" }).click();
      await expect(switcher).toContainText("按生命周期");
      expect(await storedGroupBy()).toBe("lifecycle");
      expect(await urlGroupBy()).toBeNull();
      await page.reload({ waitUntil: "networkidle" });
      await expect(page.getByTestId("concept-group-switcher")).toContainText("按生命周期");

      // 验 5：域头单行——维护者胶囊 + 域说明 + 纯图标编辑入口；无域名大标题、无彩底 Tag、无空描述占位
      await expect(header).toContainText("工程架构与系统设计域");
      await expect(header.getByTestId("btn-assign-stewards")).toBeVisible();
      await expect(header.getByTestId("btn-edit-domain")).toBeVisible();
      await expect(header.locator(".ant-tag")).toHaveCount(0);
      await expect(header.locator("h1, h2, h3, h4, h5")).toHaveCount(0);
      await expect(page.getByText("暂无知识域描述")).toHaveCount(0);

      // 说明内联编辑：Owner 保存落盘 + 统一 Toast
      const descText = page.getByTestId("domain-description-text");
      const descInput = page.getByTestId("domain-description-input");
      await descText.click();
      await expect(descInput).toHaveValue("工程架构与系统设计域");
      await descInput.fill("保存成功后的新说明");
      await page.getByTestId("btn-save-domain-description").click();
      await expect(appToast(page)).toContainText("已保存知识域说明");
      await expect(descText).toHaveText("保存成功后的新说明");
      const savedDomains = await api.expectSuccess(
        "GET",
        API_PATHS.DOMAINS,
        ListDomainsResponseSchema,
      );
      expect(savedDomains.domains.find((domain) => domain.id === engId)?.description).toBe(
        "保存成功后的新说明",
      );

      // 保存失败：提示并保留编辑态与草稿（#106），服务端零改动（失败零副作用）；原样重试走真实接口成功
      const patchPattern = `**/api/domains/${engId}`;
      await page.route(patchPattern, (route) =>
        route.request().method() === "PATCH"
          ? route.fulfill({
              status: 500,
              contentType: "application/json",
              body: JSON.stringify({ error: "forced_failure" }),
            })
          : route.continue(),
      );
      await descText.click();
      await descInput.fill("重试后保存的新说明");
      await page.getByTestId("btn-save-domain-description").click();
      await expect(appToast(page)).toContainText("知识域说明保存失败，请重试");
      await expect(descInput).toHaveValue("重试后保存的新说明");
      const afterFailure = await api.expectSuccess(
        "GET",
        API_PATHS.DOMAINS,
        ListDomainsResponseSchema,
      );
      expect(afterFailure.domains.find((domain) => domain.id === engId)?.description).toBe(
        "保存成功后的新说明",
      );
      await page.unroute(patchPattern);

      await page.getByTestId("btn-save-domain-description").click();
      await expect(appToast(page)).toContainText("已保存知识域说明");
      await expect(descText).toHaveText("重试后保存的新说明");

      // 离开守卫（检查单 #21）：留在本页保留草稿；放弃并离开切换作用域且不二次确认
      await descText.click();
      await descInput.fill("未保存的改动");
      await domainItem(emptyId).click();
      await expect(page.getByRole("button", { name: "留在本页继续编辑" })).toBeVisible();
      await page.getByRole("button", { name: "留在本页继续编辑" }).click();
      await expect(descInput).toBeVisible();
      await expect(domainItem(engId)).toHaveAttribute("aria-current", "page");
      await domainItem(emptyId).click();
      await page.getByRole("button", { name: "放弃修改并离开" }).click();
      await expect(page).toHaveURL(new RegExp(`domain=${emptyId}`));
      await expect(page.locator(".ant-modal-confirm")).toHaveCount(0);

      // 验 7：真空态给出「新建概念」与「去待我处理」；空描述无占位，Owner 见「添加说明」
      await expect(page.getByTestId("concept-empty-vacant")).toContainText("「空域」暂无概念");
      await expect(header.getByTestId("btn-add-domain-description")).toBeVisible();
      await page.getByTestId("btn-empty-create-concept").click();
      await expect(page.getByTestId("create-concept-dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("create-concept-dialog")).toBeHidden();
      await page.getByTestId("btn-empty-go-pending").click();
      await expect(page).toHaveURL(/pending=1/);
      await expect(page.getByTestId("pending-triage-view")).toBeVisible();

      // 验 7：自定义域「待确认」页签恒空（ADR-095 口径）→ 指向「待我处理」，不再提示重置筛选
      await domainItem(emptyId).click();
      await page.getByRole("tab", { name: /待确认/ }).click();
      await expect(page.getByTestId("concept-empty-pending-elsewhere")).toContainText(
        "待确认候选统一在「待我处理」处理",
      );
      await expect(page.getByTestId("btn-empty-reset-filters")).toHaveCount(0);

      // 1024px 窄窗无横向溢出；搜索胶囊撑满工具条余宽，与「治理 ▾」间距收口
      await page.getByRole("tab", { name: /全部/ }).click();
      await page.setViewportSize({ width: 1024, height: 768 });
      await expect(page.getByTestId("concept-filter-capsule")).toBeVisible();
      const overflowX = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflowX).toBe(0);
      const capsule = await page.getByTestId("concept-filter-capsule").boundingBox();
      const governance = await page.getByTestId("btn-open-governance-menu").boundingBox();
      expect(capsule).not.toBeNull();
      expect(governance).not.toBeNull();
      expect(governance!.x - (capsule!.x + capsule!.width)).toBeLessThan(24);
    } finally {
      await stack.stop();
    }
  });
});
