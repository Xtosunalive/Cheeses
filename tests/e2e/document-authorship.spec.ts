import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  API_PATHS,
  AuthSessionResponseSchema,
  DocumentDetailResponseSchema,
  DocumentsTreeResponseSchema,
  ListOrgUsersResponseSchema,
  OrgSyncResponseSchema,
  PatchDocumentAuthorResponseSchema,
  ScanLibraryResponseSchema,
  apiPathHelpers,
} from "../../packages/shared/src/index.js";
import { ApiClient, buildAuthModeExtraEnv } from "./api-e2e-context.js";
import { createIsolatedVault, startIsolatedServer, writeTextFile } from "./fixtures.js";

/**
 * 终验阻断回归（HTTP 全栈隔离）：`PATCH /api/documents/:id/author` 的指派写入
 * `ontology/sources.yaml` 真身，手动 / 监听 / 启动 / 黑名单同步共用的扫描内核必须保留它
 * （契约 06 §sources.yaml、AC-R17-01）。缺陷形态：扫描整条重建条目丢了 `author_user_id`，
 * 一次重扫即回退首位主所有者，成员随即打不开本人文档。服务端内核级回归（含显式 `null`、
 * 同哈希移动、候选归属）见 `apps/server/test/api/document-author-survives-scan.test.ts`。
 */
test("v2.0 R17 / AC-R17-01：未归目录文档的作者指派跨重扫保留，成员仍可见本人文档", async () => {
  test.setTimeout(60_000);
  const bootstrapToken = "e2e-author-scan-bootstrap-token";
  const noteRelPath = "notes/handover.md";
  const vault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });
  writeTextFile(vault.dir, noteRelPath, "# 交接说明\n\n交接材料正文。\n");
  const server = await startIsolatedServer({
    vaultDir: vault.dir,
    extraEnv: buildAuthModeExtraEnv({ authMode: "required", bootstrapToken }),
  });

  try {
    const ownerApi = new ApiClient(server.baseUrl, vault);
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
      "emp-bob,E302,Bob,,基础组,工程师,bob@example.com,13800138102,active",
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
    const bobUser = usersRes.users.find((u) => u.name === "Bob");
    expect(bobUser).toBeDefined();
    await ownerApi.request("POST", API_PATHS.ORG_ACCOUNTS, {
      user_id: bobUser!.user_id,
      username: "bob",
      password: "BobPass123!",
      system_role: "contributor",
    });

    const rescan = async () =>
      ownerApi.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});
    const authorOf = async (docId: string): Promise<string | null | undefined> => {
      const detail = await ownerApi.expectSuccess(
        "GET",
        apiPathHelpers.documentById(docId),
        DocumentDetailResponseSchema,
      );
      return detail.document.author_user_id;
    };

    await rescan();
    const tree = await ownerApi.expectSuccess(
      "GET",
      API_PATHS.DOCUMENTS_TREE,
      DocumentsTreeResponseSchema,
    );
    const docId = tree.items.find((item) => item.relative_path === noteRelPath)!.id;
    expect(await authorOf(docId)).not.toBe(bobUser!.user_id);

    const patched = await ownerApi.expectSuccess(
      "PATCH",
      apiPathHelpers.documentAuthor(docId),
      PatchDocumentAuthorResponseSchema,
      { author_user_id: bobUser!.user_id },
    );
    expect(patched.document.author_user_id).toBe(bobUser!.user_id);

    // 连续两轮重扫：指派留在接口读数与真身条目里，不被回退成首位主所有者
    for (let round = 0; round < 2; round += 1) {
      await rescan();
      expect(await authorOf(docId)).toBe(bobUser!.user_id);
    }
    const sourcesRaw = fs.readFileSync(path.join(vault.dir, "ontology", "sources.yaml"), "utf8");
    expect(sourcesRaw).toMatch(new RegExp(`author_user_id:\\s*"?${bobUser!.user_id}"?`));

    // 成员侧：归属未丢，bob 仍能打开本人文档（回退主所有者时为 404）
    const bobApi = new ApiClient(server.baseUrl, vault);
    await bobApi.expectSuccess(
      "POST",
      API_PATHS.AUTH_LOGIN,
      AuthSessionResponseSchema,
      { username: "bob", password: "BobPass123!" },
      [200],
      { captureSetCookie: true },
    );
    const bobDetail = await bobApi.request("GET", apiPathHelpers.documentById(docId));
    expect(bobDetail.status).toBe(200);
  } finally {
    await server.stop();
    vault.cleanup();
  }
});
