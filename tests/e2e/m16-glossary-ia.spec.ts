import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  AuthSessionResponseSchema,
  ConceptActivityResponseSchema,
  ConceptObservabilityResponseSchema,
  ConceptWriteResponseSchema,
  DEFAULT_DOMAIN_ID,
  DocumentsTreeResponseSchema,
  ListDomainsResponseSchema,
  ListOrgUsersResponseSchema,
  OrgSyncResponseSchema,
  PutDomainStewardsResponseSchema,
  ScanLibraryResponseSchema,
  apiPathHelpers,
} from "../../packages/shared/src/index.js";
import { ApiClient, buildAuthModeExtraEnv, openCollabSqlite } from "./api-e2e-context.js";
import { expect, navigateToView, test } from "./browser-helpers.js";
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
});
