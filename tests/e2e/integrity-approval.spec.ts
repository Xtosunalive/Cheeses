import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  AuthSessionResponseSchema,
  ConceptDetailResponseSchema,
  ConceptWriteResponseSchema,
  DocumentsTreeResponseSchema,
  ListOrgUsersResponseSchema,
  OrgSyncResponseSchema,
  ProposalActionResponseSchema,
  ProposalQueuedResponseSchema,
  WikiDraftResponseSchema,
  apiPathHelpers,
} from "../../packages/shared/src/index.js";
import { ApiClient, buildAuthModeExtraEnv } from "./api-e2e-context.js";
import { appToast, expect, test } from "./browser-helpers.js";
import { startIsolatedFullStack, writeTextFile } from "./fixtures.js";
import {
  buildChatCompletion,
  buildMockAiEnvForTasks,
  startMockLlmEndpoint,
} from "./m8-fixtures.js";

test("审批执行时重验来源，恢复后重试；阅读浮卡等待审批再解绑", async ({ page }) => {
  const mock = await startMockLlmEndpoint();
  mock.setResponseScript(() => ({
    status: 200,
    body: buildChatCompletion(JSON.stringify({ draft_markdown: "试运行方案。" })),
  }));
  const rel = "members/writer/note.md";
  const original = "灰度方案采用百分之五。";
  const bootstrapToken = "isolated-test-bootstrap";
  const stack = await startIsolatedFullStack({
    seedNotes: false,
    seedInitialConcept: false,
    extraEnv: {
      ...buildAuthModeExtraEnv({ authMode: "required", bootstrapToken }),
      ...buildMockAiEnvForTasks(mock, ["wiki"]),
    },
    prepareVault: (dir) => writeTextFile(dir, rel, original),
  });
  try {
    const owner = new ApiClient(stack.apiBaseUrl, stack.vault);
    const writer = new ApiClient(stack.apiBaseUrl, stack.vault);
    const account = { username: "writer", password: "TestWriter123!" };
    await owner.expectSuccess(
      "POST",
      API_PATHS.AUTH_BOOTSTRAP_OWNER,
      AuthSessionResponseSchema,
      {
        bootstrap_token: bootstrapToken,
        username: "owner",
        password: "TestOwner123!",
        name: "主理人",
        email: "owner@example.com",
      },
      [200, 201],
      { captureSetCookie: true },
    );
    await owner.expectSuccess(
      "POST",
      API_PATHS.ORG_SYNC,
      OrgSyncResponseSchema,
      {
        format: "csv",
        payload: [
          "external_ref,employee_code,name,aliases,department,role_title,email,phone,status",
          "emp-writer,E301,Writer,,平台组,工程师,writer@example.com,13800138101,active",
        ].join("\n"),
      },
      [200, 201],
    );
    const { users } = await owner.expectSuccess(
      "GET",
      API_PATHS.ORG_USERS,
      ListOrgUsersResponseSchema,
    );
    const user = users.find((u) => u.name === "Writer")!;
    await owner.request("POST", API_PATHS.ORG_ACCOUNTS, {
      user_id: user.user_id,
      ...account,
      system_role: "contributor",
    });
    await writer.expectSuccess(
      "POST",
      API_PATHS.AUTH_LOGIN,
      AuthSessionResponseSchema,
      account,
      [200],
      { captureSetCookie: true },
    );
    await owner.request("POST", API_PATHS.DOMAINS, {
      name: "模拟知识域",
      color: "sky",
      description: "协同审批",
      match_tags: ["模拟"],
    });
    const ontology = path.join(stack.vault.dir, "ontology/ontology.yaml");
    fs.appendFileSync(
      ontology,
      `\nmember_source_dirs:\n  - user_id: "${user.user_id}"\n    path_prefix: "members/writer/"\n`,
    );
    const scan = await owner.request("POST", API_PATHS.LIBRARY_SCAN, {});
    expect(scan.status, JSON.stringify(scan.json)).toBe(200);
    const tree = await owner.expectSuccess(
      "GET",
      API_PATHS.DOCUMENTS_TREE,
      DocumentsTreeResponseSchema,
    );
    expect(tree.items.map((d) => d.relative_path)).toContain(rel);
    const doc = tree.items.find((d) => d.relative_path === rel)!;
    const ev = {
      document_id: doc.id,
      relative_path: rel,
      content_hash: doc.content_hash,
      locator: "L1",
      excerpt: original,
    };
    const { concept, file_sha256 } = await owner.expectSuccess(
      "POST",
      API_PATHS.CONCEPTS,
      ConceptWriteResponseSchema,
      { name: "灰度方案", summary: "按比例发布", key_points: [], evidence: [ev] },
    );
    const detail = () =>
      owner.expectSuccess(
        "GET",
        apiPathHelpers.conceptById(concept.id),
        ConceptDetailResponseSchema,
      );
    const draft = await owner.expectSuccess(
      "POST",
      API_PATHS.AI_WIKI_DRAFT,
      WikiDraftResponseSchema,
      { concept_id: concept.id, one_time_consent: true },
    );
    const applied = await writer.expectSuccess(
      "POST",
      apiPathHelpers.conceptWikiApply(concept.id),
      ProposalQueuedResponseSchema,
      {
        draft_id: draft.draft_id,
        base_file_sha256: draft.base_file_sha256,
        draft_sha256: draft.draft_sha256,
        mode: "fill",
      },
      [202],
    );
    const approve = apiPathHelpers.governanceProposalApprove(applied.proposal.proposal_id);
    await writer.expectError("POST", approve, 403, {});
    const file = path.join(stack.vault.dir, rel);
    fs.unlinkSync(file);
    await owner.expectError("POST", approve, 422, {}, "VALIDATION_ERROR");
    writeTextFile(stack.vault.dir, rel, "灰度方案采用百分之二十。");
    await owner.expectError("POST", approve, 422, {}, "VALIDATION_ERROR");
    expect((await detail()).file_sha256).toBe(file_sha256);
    expect((await detail()).wiki_draft?.draft_id).toBe(draft.draft_id);
    writeTextFile(stack.vault.dir, rel, original);
    const done = await owner.expectSuccess("POST", approve, ProposalActionResponseSchema, {});
    expect(done.proposal.status).toBe("approved");
    expect((await detail()).wiki_draft).toBeUndefined();
    expect(
      fs.readFileSync(path.join(stack.vault.dir, concept.note_path), "utf8").split("试运行方案。"),
    ).toHaveLength(2);
    await page.goto(stack.webBaseUrl);
    await page.getByTestId("login-username-input").fill(account.username);
    await page.getByTestId("login-password-input").fill(account.password);
    await page.getByTestId("btn-login-submit").click();
    await expect(page.getByTestId("auth-login-card")).toBeHidden();
    await page.goto(`${stack.webBaseUrl}#/sources/${doc.id}`);
    await page.locator(`[data-concept-key="certified::${concept.id}"]`).first().click();
    await expect(page.getByTestId("hover-evidence-excerpt")).toContainText(original);
    const changeTags = async (tags: string[]) => {
      const current = await detail();
      return owner.expectSuccess(
        "PATCH",
        apiPathHelpers.conceptById(concept.id),
        ConceptWriteResponseSchema,
        {
          name: concept.name,
          summary: concept.summary,
          key_points: concept.key_points,
          tags,
          expected_file_sha256: current.file_sha256,
        },
      );
    };
    const initialVersion = (await detail()).file_sha256;
    await changeTags(["临时标签"]);
    const [r] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith(concept.id)),
      page.getByTestId("hover-card-remove-evidence-btn").click(),
    ]);
    expect(r.status()).toBe(202);
    await expect(appToast(page)).toContainText("等待域维护者审批");
    const { proposal } = ProposalQueuedResponseSchema.parse(await r.json());
    expect(proposal.patch_payload.remove_evidence).toEqual([
      { document_id: doc.id, locator: "L1", excerpt: original },
    ]);
    expect(proposal.base_file_sha256).toBe(initialVersion);
    expect((await detail()).concept.evidence).toHaveLength(1);
    await changeTags([]);
    await owner.expectSuccess(
      "POST",
      apiPathHelpers.governanceProposalApprove(proposal.proposal_id),
      ProposalActionResponseSchema,
      {},
    );
    expect((await detail()).concept.evidence).toHaveLength(0);
    expect((await detail()).concept.tags).toEqual([]);
    expect(proposal.base_snapshot.tags).toEqual([]);
    expect(fs.readFileSync(file, "utf8")).toBe(original);
  } finally {
    await stack.stop();
    await mock.stop();
  }
});
