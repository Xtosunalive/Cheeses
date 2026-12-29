import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  AuditChainVerifyResponseSchema,
  AuthSessionResponseSchema,
  ChangesSinceResponseSchema,
  ConceptActivityResponseSchema,
  ConceptDetailResponseSchema,
  ConceptWriteResponseSchema,
  DocumentsTreeResponseSchema,
  ListConceptsResponseSchema,
  ListDomainsResponseSchema,
  ListOrgUsersResponseSchema,
  ListProposalsResponseSchema,
  OrgSyncResponseSchema,
  ProposalActionResponseSchema,
  ProposalQueuedResponseSchema,
  PutDomainStewardsResponseSchema,
  ScanLibraryResponseSchema,
  apiPathHelpers,
} from "../../packages/shared/src/index.js";
import { ApiClient, buildAuthModeExtraEnv, openCollabSqlite } from "./api-e2e-context.js";
import { expect, navigateToView, summaryInput, test } from "./browser-helpers.js";
import { type IsolatedFullStackHandle, startIsolatedFullStack, writeTextFile } from "./fixtures.js";

/**
 * v2.0 M17 隔离端到端套件（剧本 20 / AC-R17-01~02 / EC-19 / ADR-088 / ADR-091 / ADR-094）：
 * - 全程运行于 `os.tmpdir()` 隔离库与随机空闲端口，严禁触碰 3100 端口或真实笔记库；
 * - ① 作者自理与 ADR-094 候选隔离（本人文档 pending 自理确认 L1 放行；他人不可见且调确认/忽略返 403/404、不建提案）；
 * - ② 字段级 3-Way 自动合并（基于同一基线并发追加 evidence 与 tags 双方 200 无损合入）与 409 同字段冲突一键转提案；
 * - ③ L3 正式定义修改转 ChangeProposal（202）派单所属域 Steward、非所属域审批 403、Steward 单签批准落盘、
 *      概念「活动信息流」留痕、双端 `changes-since` 增量轮询（脏表单仅提示不覆盖）与哈希审计链校验 `valid: true`。
 */

async function loginViaUi(
  page: import("@playwright/test").Page,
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

async function logoutViaApiInBrowser(
  page: import("@playwright/test").Page,
  baseUrl: string,
): Promise<void> {
  await page.evaluate(async (logoutPath) => {
    await fetch(logoutPath, { method: "POST" });
  }, API_PATHS.AUTH_LOGOUT);
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await expect(page.getByTestId("auth-login-card")).toBeVisible();
}

async function loginApiAs(
  baseUrl: string,
  vault: IsolatedFullStackHandle["vault"],
  username: string,
  password: string,
): Promise<ApiClient> {
  const client = new ApiClient(baseUrl, vault);
  await client.expectSuccess(
    "POST",
    API_PATHS.AUTH_LOGIN,
    AuthSessionResponseSchema,
    { username, password },
    [200],
    { captureSetCookie: true },
  );
  return client;
}

test.describe("cheeses v2.0 M17 E2E（剧本 20：双端协同、3-Way 自动合并与 Steward 提案审批）", () => {
  test("剧本 20①②③④：作者自理与候选隔离 / 3-Way 合并与 409 一键转提案 / L3 提案审批、活动流、增量轮询与审计链", async ({
    page,
    browser,
  }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(12_000);
    const bootstrapToken = "e2e-m17-bootstrap-token";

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
            "# Alice 协同笔记",
            "",
            "#架构",
            "",
            "本文记录 [[Alice自理概念]] 与 [[协同测试概念]] 的一处实践。",
            "",
          ].join("\n"),
        );
        writeTextFile(
          vaultDir,
          "members/bob/bob-note.md",
          [
            "# Bob 协同笔记",
            "",
            "#架构",
            "",
            "本文记录 [[Bob私有概念]] 与 [[协同测试概念]] 的另一处补充。",
            "",
          ].join("\n"),
        );
      },
    });

    try {
      // =========================================================================
      // 0. 引导 Owner、同步组织人员（Alice / Bob / Steward）、配置 member_source_dirs[] 与域 Steward
      // =========================================================================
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
        "emp-alice,E301,Alice,,平台组,工程师,alice@example.com,13800138101,active",
        "emp-bob,E302,Bob,,基础组,工程师,bob@example.com,13800138102,active",
        "emp-steward,E303,Steward,,架构组,域维护者,steward@example.com,13800138103,active",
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
      const stewardUser = usersRes.users.find((u) => u.name === "Steward");
      expect(aliceUser).toBeDefined();
      expect(bobUser).toBeDefined();
      expect(stewardUser).toBeDefined();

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
      await ownerApi.request("POST", API_PATHS.ORG_ACCOUNTS, {
        user_id: stewardUser!.user_id,
        username: "steward",
        password: "StewardPass123!",
        system_role: "contributor",
      });

      const domainRes = await ownerApi.request("POST", API_PATHS.DOMAINS, {
        name: "工程笔记",
        color: "sky",
        description: "协同测试知识域",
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

      // 指派 Steward 为「工程笔记」域维护者
      const stewardAssign = await ownerApi.expectSuccess(
        "PUT",
        apiPathHelpers.domainStewards(engDomain!.id),
        PutDomainStewardsResponseSchema,
        { steward_user_ids: [stewardUser!.user_id] },
      );
      expect(stewardAssign.domain.steward_user_ids).toContain(stewardUser!.user_id);

      // 配置 member_source_dirs[] 并扫描入库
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

      const aliceDocDetail = (
        await ownerApi.request("GET", apiPathHelpers.documentById(aliceDocId!))
      ).json as { document: { content_hash: string } };
      const bobDocDetail = (await ownerApi.request("GET", apiPathHelpers.documentById(bobDocId!)))
        .json as { document: { content_hash: string } };

      // Owner 创建已确认概念「协同测试概念」（归属「工程笔记」域）
      const collabConceptRes = await ownerApi.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS,
        ConceptWriteResponseSchema,
        {
          name: "协同测试概念",
          aliases: ["CollabTerm"],
          summary: "用于验证双端并发合并与提案审批的基线定义。",
          key_points: ["基线要点一"],
          tags: ["初始标签"],
          domain_ids: [engDomain!.id],
          evidence: [
            {
              document_id: bobDocId!,
              relative_path: "members/bob/bob-note.md",
              content_hash: bobDocDetail.document.content_hash,
              locator: "L5",
              excerpt: "本文记录 [[Bob私有概念]] 与 [[协同测试概念]] 的另一处补充。",
            },
          ],
        },
        [200, 201],
      );
      const collabConceptId = collabConceptRes.concept.id;

      const aliceApi = await loginApiAs(stack.apiBaseUrl, stack.vault, "alice", "AlicePass123!");
      const bobApi = await loginApiAs(stack.apiBaseUrl, stack.vault, "bob", "BobPass123!");

      // =========================================================================
      // ① 作者自理与 ADR-094 候选隔离
      // =========================================================================
      const alicePending = await aliceApi.expectSuccess(
        "GET",
        `${API_PATHS.CONCEPTS}?status=pending`,
        ListConceptsResponseSchema,
      );
      const aliceSelfCandidate = alicePending.items.find((item) => item.name === "Alice自理概念");
      expect(aliceSelfCandidate).toBeDefined();
      expect(alicePending.items.find((item) => item.name === "Bob私有概念")).toBeUndefined();

      // Bob 看不到 Alice 的未确认候选；调确认/忽略接口返回 403 或 404，且不建提案
      const bobPending = await bobApi.expectSuccess(
        "GET",
        `${API_PATHS.CONCEPTS}?status=pending`,
        ListConceptsResponseSchema,
      );
      expect(bobPending.items.find((item) => item.name === "Alice自理概念")).toBeUndefined();

      const bobConfirmRes = await bobApi.request("POST", API_PATHS.CONCEPTS_CONFIRM, {
        pending_key: aliceSelfCandidate!.id,
        name: "Alice自理概念",
        summary: "越权确认尝试",
        key_points: ["越权要点"],
      });
      expect([403, 404]).toContain(bobConfirmRes.status);

      const bobRejectRes = await bobApi.request("POST", API_PATHS.CONCEPTS_REJECT, {
        pending_key: aliceSelfCandidate!.id,
      });
      expect([403, 404]).toContain(bobRejectRes.status);

      const dbBeforeSelfConfirm = openCollabSqlite(stack.vault.dir, true);
      try {
        const propCnt = dbBeforeSelfConfirm
          .prepare("SELECT COUNT(*) AS cnt FROM change_proposals")
          .get() as { cnt: number };
        expect(propCnt.cnt).toBe(0);
      } finally {
        dbBeforeSelfConfirm.close();
      }

      // Alice 登录浏览器对本人归属文档产出的「Alice自理概念」自理确认（L1 放行）
      await loginViaUi(page, stack.webBaseUrl, "alice", "AlicePass123!");
      await navigateToView(page, "概念库");
      await page.getByTestId("glossary-tree-pending").click();
      await page.getByText("Alice自理概念").first().click();
      await expect(page.getByTestId("pending-concept-detail")).toBeVisible();

      await summaryInput(page).fill("Alice 本人文档产出的自理确认概念。");
      await page.getByTestId("pending-key-points-collapse").click();
      const pendingPoint = page
        .getByLabel(/要点/)
        .or(page.getByPlaceholder(/要点/))
        .and(page.locator("input, textarea"))
        .first();
      await pendingPoint.fill("L1 作者自理直落");

      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(API_PATHS.CONCEPTS_CONFIRM) &&
            res.request().method() === "POST" &&
            (res.status() === 200 || res.status() === 201),
        ),
        page.getByTestId("btn-confirm-concept").click(),
      ]);
      await expect(page.getByTestId("certified-concept-detail")).toBeVisible();

      // =========================================================================
      // ② 字段级 3-Way 自动合并与 409 一键转提案
      // =========================================================================
      const detailBeforeMerge = await aliceApi.expectSuccess(
        "GET",
        apiPathHelpers.conceptById(collabConceptId),
        ConceptDetailResponseSchema,
      );
      const baseSha = detailBeforeMerge.file_sha256;

      // Alice 与 Bob 基于同一基线 baseSha 并发追加 evidence 与 tags
      const aliceMergeRes = await aliceApi.expectSuccess(
        "PATCH",
        apiPathHelpers.conceptById(collabConceptId),
        ConceptWriteResponseSchema,
        {
          name: detailBeforeMerge.concept.name,
          aliases: detailBeforeMerge.concept.aliases,
          summary: detailBeforeMerge.concept.summary,
          key_points: detailBeforeMerge.concept.key_points,
          tags: detailBeforeMerge.concept.tags,
          append_evidence: {
            document_id: aliceDocId!,
            relative_path: "members/alice/alice-note.md",
            content_hash: aliceDocDetail.document.content_hash,
            locator: "L5",
            excerpt: "本文记录 [[Alice自理概念]] 与 [[协同测试概念]] 的一处实践。",
          },
          expected_file_sha256: baseSha,
        },
        [200],
      );
      expect(aliceMergeRes.concept.evidence.length).toBeGreaterThanOrEqual(2);

      const bobMergeRes = await bobApi.expectSuccess(
        "PATCH",
        apiPathHelpers.conceptById(collabConceptId),
        ConceptWriteResponseSchema,
        {
          name: detailBeforeMerge.concept.name,
          aliases: detailBeforeMerge.concept.aliases,
          summary: detailBeforeMerge.concept.summary,
          key_points: detailBeforeMerge.concept.key_points,
          tags: [...detailBeforeMerge.concept.tags, "协同标签"],
          expected_file_sha256: baseSha,
        },
        [200],
      );
      expect(bobMergeRes.concept.tags).toContain("协同标签");
      expect(
        bobMergeRes.concept.evidence.some(
          (ev) => ev.relative_path === "members/alice/alice-note.md",
        ),
      ).toBe(true);

      // 409 同字段并发冲突 + 前端一键转提案：
      // Steward（有 L3 直写权限）在浏览器打开编辑态持有 conflictBaseSha，
      // Owner 通过 API 基于同一基线先改 summary 落盘，Steward 保存触发 409 并点击「一键转提案」
      const conflictBaseDetail = await ownerApi.expectSuccess(
        "GET",
        apiPathHelpers.conceptById(collabConceptId),
        ConceptDetailResponseSchema,
      );
      const conflictBaseSha = conflictBaseDetail.file_sha256;

      await logoutViaApiInBrowser(page, stack.webBaseUrl);
      await loginViaUi(page, stack.webBaseUrl, "steward", "StewardPass123!");
      await page.goto(`${stack.webBaseUrl}#/glossary/${encodeURIComponent(collabConceptId)}`, {
        waitUntil: "networkidle",
      });
      await expect(page.getByTestId("certified-concept-detail")).toBeVisible();
      await page.getByTestId("btn-edit-concept").click();
      await summaryInput(page).fill("Steward 前端并发修改冲突简介");

      // Owner 基于 conflictBaseSha 先写盘 summary
      await ownerApi.expectSuccess(
        "PATCH",
        apiPathHelpers.conceptById(collabConceptId),
        ConceptWriteResponseSchema,
        {
          name: conflictBaseDetail.concept.name,
          aliases: conflictBaseDetail.concept.aliases,
          summary: "Owner 远端先落盘简介",
          key_points: conflictBaseDetail.concept.key_points,
          tags: conflictBaseDetail.concept.tags,
          expected_file_sha256: conflictBaseSha,
        },
        [200],
      );

      // Steward 在浏览器点击保存 -> 触发 409 MERGE_CONFLICT
      const [conflictResp] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(apiPathHelpers.conceptById(collabConceptId)) &&
            res.request().method() === "PATCH",
        ),
        page.getByTestId("btn-save-concept").click(),
      ]);
      expect(conflictResp.status()).toBe(409);
      const conflictJson = (await conflictResp.json()) as {
        error?: {
          code?: string;
          conflict_fields?: string[];
          details?: Array<{ field?: string }>;
        };
      };
      const conflictFields =
        conflictJson.error?.conflict_fields ??
        (conflictJson.error?.details?.map((d) => d.field).filter(Boolean) as
          | string[]
          | undefined) ??
        [];
      expect(conflictFields).toContain("summary");

      const conflictDialog = page.getByTestId("conflict-409-dialog");
      await expect(conflictDialog).toBeVisible();
      await expect(conflictDialog).toContainText(/summary|简介/);

      // 点击「一键转提案」提交 ChangeProposal
      const createProposalBtn = conflictDialog
        .getByTestId("btn-conflict-create-proposal")
        .or(conflictDialog.getByRole("button", { name: /提交申请|一键转提案|转为提案/ }));
      await expect(createProposalBtn).toBeVisible();
      const [proposalCreateResp] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(API_PATHS.GOVERNANCE_PROPOSALS) && res.request().method() === "POST",
        ),
        createProposalBtn.click(),
      ]);
      expect([200, 201, 202]).toContain(proposalCreateResp.status());
      await expect(conflictDialog).toBeHidden();

      // =========================================================================
      // ③ L3 提案分片、Steward 单签审批、活动流、changes-since 轮询与哈希审计链
      // =========================================================================
      const latestBeforeL3 = await aliceApi.expectSuccess(
        "GET",
        apiPathHelpers.conceptById(collabConceptId),
        ConceptDetailResponseSchema,
      );

      // Contributor A (Alice) 修改正式定义 (summary) -> 强制转 ChangeProposal 返 202
      const l3QueuedRes = await aliceApi.expectSuccess(
        "PATCH",
        apiPathHelpers.conceptById(collabConceptId),
        ProposalQueuedResponseSchema,
        {
          name: latestBeforeL3.concept.name,
          aliases: latestBeforeL3.concept.aliases,
          summary: "Alice L3 提案修订后的正式定义",
          key_points: ["Alice 修订正式要点"],
          tags: latestBeforeL3.concept.tags,
          expected_file_sha256: latestBeforeL3.file_sha256,
        },
        [202],
      );
      expect(l3QueuedRes.queued).toBe(true);
      expect(l3QueuedRes.proposal.status).toBe("pending");
      expect(l3QueuedRes.proposal.assignee_steward_ids).toContain(stewardUser!.user_id);
      const l3ProposalId = l3QueuedRes.proposal.proposal_id;

      // 非所属域成员 / Bob 尝试审批 -> 403
      await bobApi.expectError(
        "POST",
        apiPathHelpers.governanceProposalApprove(l3ProposalId),
        403,
        { comment: "非维护者越权审批" },
      );

      // 所属域 Steward 在界面中打开治理待办 -> 待我审阅队列并批准该提案
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.getByTestId("top-governance-badge").click();
      await expect(page.getByTestId("governance-inbox-view")).toBeVisible();
      await page.getByRole("tab", { name: /待我审批/ }).click();

      const proposalCard = page.getByTestId(`steward-proposal-item-${l3ProposalId}`);
      await expect(proposalCard).toBeVisible();

      await page.getByTestId(`btn-review-proposal-${l3ProposalId}`).click();
      await expect(page.getByTestId("proposal-review-drawer")).toBeVisible();

      const approveBtn = page.getByTestId("btn-approve-proposal");
      await expect(approveBtn).toBeVisible();

      const [approveResp] = await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(apiPathHelpers.governanceProposalApprove(l3ProposalId)) &&
            res.request().method() === "POST",
        ),
        approveBtn.click(),
      ]);
      expect(approveResp.status()).toBe(200);
      const approveBody = ProposalActionResponseSchema.parse(await approveResp.json());
      expect(approveBody.proposal.status).toBe("approved");
      expect(approveBody.applied_concept?.summary).toBe("Alice L3 提案修订后的正式定义");

      // 核对概念「活动信息流」Tab 出现合并与提案批准事件
      await page.goto(`${stack.webBaseUrl}#/glossary/${encodeURIComponent(collabConceptId)}`, {
        waitUntil: "networkidle",
      });
      await expect(page.getByTestId("certified-concept-detail")).toBeVisible();
      await page.getByRole("tab", { name: "记录" }).click();
      await expect(page.getByTestId("concept-activity-tab")).toBeVisible();

      const activityData = await ownerApi.expectSuccess(
        "GET",
        apiPathHelpers.conceptActivity(collabConceptId),
        ConceptActivityResponseSchema,
      );
      expect(activityData.events.length).toBeGreaterThanOrEqual(2);
      await expect(page.getByTestId("activity-event-item").first()).toBeVisible();

      // 校验 GET /api/system/changes-since 游标接口
      const changesRes = await aliceApi.expectSuccess(
        "GET",
        `${API_PATHS.SYSTEM_CHANGES_SINCE}?cursor=0`,
        ChangesSinceResponseSchema,
      );
      expect(changesRes.latest_cursor).toBeGreaterThan(0);
      expect(changesRes.changes.length).toBeGreaterThan(0);

      // 双端 changes-since 增量刷新 + 脏表单仅提示不覆盖
      const bobContext = await browser.newContext();
      const bobPage = await bobContext.newPage();
      bobPage.setDefaultTimeout(12_000);
      try {
        await loginViaUi(bobPage, stack.webBaseUrl, "bob", "BobPass123!");
        await bobPage.goto(`${stack.webBaseUrl}#/glossary/${encodeURIComponent(collabConceptId)}`, {
          waitUntil: "networkidle",
        });
        await expect(bobPage.getByTestId("certified-concept-detail")).toBeVisible();

        // 1) 干净态：远端通过 API 追加标签后，Bob 端轮询自动刷新可见更新
        const prePollDetail = await ownerApi.expectSuccess(
          "GET",
          apiPathHelpers.conceptById(collabConceptId),
          ConceptDetailResponseSchema,
        );
        await ownerApi.expectSuccess(
          "PATCH",
          apiPathHelpers.conceptById(collabConceptId),
          ConceptWriteResponseSchema,
          {
            name: prePollDetail.concept.name,
            aliases: prePollDetail.concept.aliases,
            summary: prePollDetail.concept.summary,
            key_points: prePollDetail.concept.key_points,
            tags: [...prePollDetail.concept.tags, "增量同步标签"],
            expected_file_sha256: prePollDetail.file_sha256,
          },
          [200],
        );

        await expect(bobPage.getByText("增量同步标签").first()).toBeVisible({ timeout: 15_000 });

        // 2) 脏表单态：Bob 进入编辑态并修改 summary（未保存），远端再改一次后仅提示不覆盖
        await bobPage.getByTestId("btn-edit-concept").click();
        const bobSummaryField = summaryInput(bobPage);
        await bobSummaryField.fill("Bob 本地未保存脏草稿");

        const dirtyPollDetail = await ownerApi.expectSuccess(
          "GET",
          apiPathHelpers.conceptById(collabConceptId),
          ConceptDetailResponseSchema,
        );
        await ownerApi.expectSuccess(
          "PATCH",
          apiPathHelpers.conceptById(collabConceptId),
          ConceptWriteResponseSchema,
          {
            name: dirtyPollDetail.concept.name,
            aliases: dirtyPollDetail.concept.aliases,
            summary: dirtyPollDetail.concept.summary,
            key_points: dirtyPollDetail.concept.key_points,
            tags: [...dirtyPollDetail.concept.tags, "脏表单保护标签"],
            expected_file_sha256: dirtyPollDetail.file_sha256,
          },
          [200],
        );

        const remoteUpdateNotice = bobPage
          .getByTestId("remote-changes-banner")
          .or(bobPage.getByText(/远端有新变更|点击刷新/));
        await expect(remoteUpdateNotice.first()).toBeVisible({ timeout: 15_000 });
        await expect(bobSummaryField).toHaveValue("Bob 本地未保存脏草稿");
      } finally {
        await bobContext.close();
      }

      // 核对 Steward 审批队列已清空该待审提案
      const stewardApi = await loginApiAs(
        stack.apiBaseUrl,
        stack.vault,
        "steward",
        "StewardPass123!",
      );
      const queueAfter = await stewardApi.expectSuccess(
        "GET",
        `${API_PATHS.GOVERNANCE_PROPOSALS}?scope=steward_queue&status=pending`,
        ListProposalsResponseSchema,
      );
      expect(queueAfter.items.find((p) => p.proposal_id === l3ProposalId)).toBeUndefined();

      // 验证哈希审计链校验接口返回 valid: true
      const chainVerify = await ownerApi.expectSuccess(
        "GET",
        API_PATHS.AUDIT_CHAIN_VERIFY,
        AuditChainVerifyResponseSchema,
      );
      expect(chainVerify.valid).toBe(true);
    } finally {
      await stack.stop();
    }
  });
});
