import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  type ConceptDetailResponse,
  type ConceptWriteResponse,
  apiPathHelpers,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

function extractCookie(res: Response): string {
  const raw = res.headers.get("set-cookie");
  if (!raw) throw new Error("Missing set-cookie header");
  return raw.split(";")[0]!;
}

async function login(
  app: ReturnType<typeof createApp>["app"],
  username: string,
  password: string,
): Promise<string> {
  const res = await app.request(API_PATHS.AUTH_LOGIN, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  expect(res.status).toBe(200);
  return extractCookie(res);
}

async function jsonRequest(
  app: ReturnType<typeof createApp>["app"],
  method: string,
  urlPath: string,
  body?: unknown,
  cookie?: string,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  const init: RequestInit = { method };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  if (cookie) {
    headers.cookie = cookie;
  }
  init.headers = headers;
  const res = await app.request(urlPath, init);
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

describe("M34 #118: 通用审批概念分类设置、清空与未提交意图", () => {
  it("通用审批通过后正确落盘设置、清空与未提交分类，并保持冲突与权限保护", async () => {
    const vault = createTempVault("cheeses-m34-118-");
    const noteAbs = path.join(vault.realDir, "notes/source.md");
    fs.mkdirSync(path.dirname(noteAbs), { recursive: true });
    fs.writeFileSync(
      noteAbs,
      ["第一条证据：测试概念方法论的原文。", "第二条证据：补充说明与边界条件。", ""].join("\n"),
      "utf8",
    );

    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "required",
      bootstrapToken: "m34-boot-token",
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();

    const bootRes = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        bootstrap_token: "m34-boot-token",
        username: "alice",
        password: "Password123!",
        name: "Alice Owner",
      }),
    });
    expect(bootRes.status).toBe(200);
    const ownerCookie = extractCookie(bootRes);

    // 注册 Contributor（bob）
    const syncRes = await jsonRequest(
      app,
      "POST",
      API_PATHS.ORG_SYNC,
      {
        format: "json",
        payload: {
          users: [{ external_ref: "ext-bob", name: "Bob", department: "R&D", role_title: "Eng" }],
        },
      },
      ownerCookie,
    );
    expect(syncRes.status).toBe(200);

    const usersRes = await jsonRequest(app, "GET", API_PATHS.ORG_USERS, undefined, ownerCookie);
    const users = usersRes.json.users as Array<{ user_id: string; name: string }>;
    const bobId = users.find((u) => u.name === "Bob")!.user_id;

    const accRes = await jsonRequest(
      app,
      "POST",
      API_PATHS.ORG_ACCOUNTS,
      {
        user_id: bobId,
        username: "bob",
        password: "Password123!",
        system_role: "contributor",
      },
      ownerCookie,
    );
    expect(accRes.status).toBe(200);
    const bobCookie = await login(app, "bob", "Password123!");

    // 扫描文档，注册两个概念分类：method 与 pattern
    expect(
      (await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN, undefined, ownerCookie)).status,
    ).toBe(200);
    const sourceDoc = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "notes/source.md",
    )?.document!;
    expect(sourceDoc).toBeDefined();
    for (const [key, label] of [
      ["method", "方法论"],
      ["pattern", "设计模式"],
    ] as const) {
      const reg = await jsonRequest(
        app,
        "POST",
        API_PATHS.ONTOLOGY_CONCEPT_TYPES,
        { key, label, description: `${label}分类`, suggested_property_keys: [] },
        ownerCookie,
      );
      expect(reg.status).toBe(200);
    }

    // 创建一个带初始分类 method 的概念（含两条摘录）
    const createRes = await jsonRequest(
      app,
      "POST",
      API_PATHS.CONCEPTS,
      {
        name: "测试方法概念",
        type: "method",
        summary: "初始简介：用于验证通用审批分类落盘。",
        key_points: ["核心要点"],
        evidence: [
          {
            document_id: sourceDoc.id,
            relative_path: sourceDoc.relative_path,
            content_hash: sourceDoc.content_hash,
            locator: "L1",
            excerpt: "第一条证据：测试概念方法论的原文。",
          },
          {
            document_id: sourceDoc.id,
            relative_path: sourceDoc.relative_path,
            content_hash: sourceDoc.content_hash,
            locator: "L2",
            excerpt: "第二条证据：补充说明与边界条件。",
          },
        ],
      },
      ownerCookie,
    );
    expect(createRes.status).toBe(200);
    const created = createRes.json as unknown as ConceptWriteResponse;
    const conceptId = created.concept.id;
    let currentSha = created.file_sha256;
    expect(created.concept.type).toBe("method");

    // 对照组：直接写入 PATCH 可设置分类为 pattern
    const directSetRes = await jsonRequest(
      app,
      "PATCH",
      apiPathHelpers.conceptById(conceptId),
      {
        name: "测试方法概念",
        type: "pattern",
        summary: "直接写入修改分类为 pattern。",
        key_points: ["核心要点"],
        expected_file_sha256: currentSha,
      },
      ownerCookie,
    );
    expect(directSetRes.status).toBe(200);
    const directSet = directSetRes.json as unknown as ConceptWriteResponse;
    expect(directSet.concept.type).toBe("pattern");
    currentSha = directSet.file_sha256;

    // 用例 1：通用审批设置分类（pattern -> method）并组合移除一条摘录
    const p1Create = await jsonRequest(
      app,
      "POST",
      API_PATHS.GOVERNANCE_PROPOSALS,
      {
        target_kind: "concept",
        target_id: conceptId,
        action_id: "concept.update",
        base_file_sha256: currentSha,
        patch_payload: {
          type: "method",
          summary: "审批设置分类为 method 并移除第二条摘录。",
          remove_evidence: [
            {
              document_id: sourceDoc.id,
              locator: "L2",
              excerpt: "第二条证据：补充说明与边界条件。",
            },
          ],
        },
      },
      bobCookie,
    );
    expect(p1Create.status).toBe(200);
    const p1Id = (p1Create.json.proposal as { proposal_id: string }).proposal_id;

    // 权限保护：Contributor 无权审批，应返回 403 且文件与数据不变
    const diskBeforeForbidden = fs.readFileSync(
      path.join(vault.realDir, created.concept.note_path),
      "utf8",
    );
    const forbiddenApprove = await jsonRequest(
      app,
      "POST",
      apiPathHelpers.governanceProposalApprove(p1Id),
      { comment: "越权审批" },
      bobCookie,
    );
    expect(forbiddenApprove.status).toBe(403);
    expect(fs.readFileSync(path.join(vault.realDir, created.concept.note_path), "utf8")).toBe(
      diskBeforeForbidden,
    );

    // Owner 审批通过 p1
    const p1Approve = await jsonRequest(
      app,
      "POST",
      apiPathHelpers.governanceProposalApprove(p1Id),
      { comment: "同意设置分类并移除摘录" },
      ownerCookie,
    );
    expect(p1Approve.status).toBe(200);

    const afterP1 = await jsonRequest(
      app,
      "GET",
      apiPathHelpers.conceptById(conceptId),
      undefined,
      ownerCookie,
    );
    expect(afterP1.status).toBe(200);
    const detail1 = afterP1.json as unknown as ConceptDetailResponse;
    expect(detail1.concept.type).toBe("method");
    expect(detail1.concept.summary).toBe("审批设置分类为 method 并移除第二条摘录。");
    expect(detail1.concept.evidence).toHaveLength(1);
    currentSha = detail1.file_sha256;

    // 用例 2：通用审批未提交分类（省略 type）只改 summary，应保留现值 method
    const p2Create = await jsonRequest(
      app,
      "POST",
      API_PATHS.GOVERNANCE_PROPOSALS,
      {
        target_kind: "concept",
        target_id: conceptId,
        action_id: "concept.update",
        base_file_sha256: currentSha,
        patch_payload: {
          summary: "审批仅改简介，未提交分类。",
        },
      },
      bobCookie,
    );
    expect(p2Create.status).toBe(200);
    const p2Id = (p2Create.json.proposal as { proposal_id: string }).proposal_id;
    const p2Approve = await jsonRequest(
      app,
      "POST",
      apiPathHelpers.governanceProposalApprove(p2Id),
      { comment: "同意仅改简介" },
      ownerCookie,
    );
    expect(p2Approve.status).toBe(200);

    const afterP2 = await jsonRequest(
      app,
      "GET",
      apiPathHelpers.conceptById(conceptId),
      undefined,
      ownerCookie,
    );
    const detail2 = afterP2.json as unknown as ConceptDetailResponse;
    expect(detail2.concept.type).toBe("method");
    expect(detail2.concept.summary).toBe("审批仅改简介，未提交分类。");
    currentSha = detail2.file_sha256;

    // 用例 3：通用审批清空分类（type: null）并组合修改简介
    const p3Create = await jsonRequest(
      app,
      "POST",
      API_PATHS.GOVERNANCE_PROPOSALS,
      {
        target_kind: "concept",
        target_id: conceptId,
        action_id: "concept.update",
        base_file_sha256: currentSha,
        patch_payload: {
          type: null,
          summary: "审批清空分类并修改简介。",
        },
      },
      bobCookie,
    );
    expect(p3Create.status).toBe(200);
    const p3Id = (p3Create.json.proposal as { proposal_id: string }).proposal_id;
    const p3Approve = await jsonRequest(
      app,
      "POST",
      apiPathHelpers.governanceProposalApprove(p3Id),
      { comment: "同意清空分类" },
      ownerCookie,
    );
    expect(p3Approve.status).toBe(200);

    const afterP3 = await jsonRequest(
      app,
      "GET",
      apiPathHelpers.conceptById(conceptId),
      undefined,
      ownerCookie,
    );
    const detail3 = afterP3.json as unknown as ConceptDetailResponse;
    expect(detail3.concept.type).toBeUndefined();
    expect(detail3.concept.summary).toBe("审批清空分类并修改简介。");
    currentSha = detail3.file_sha256;

    // 用例 4：过期基线冲突（先直接修改同一字段 type 为 pattern，再审批基于旧 sha 将 type 改为 method 的提案）
    const staleCreate = await jsonRequest(
      app,
      "POST",
      API_PATHS.GOVERNANCE_PROPOSALS,
      {
        target_kind: "concept",
        target_id: conceptId,
        action_id: "concept.update",
        base_file_sha256: currentSha,
        patch_payload: {
          type: "method",
        },
      },
      bobCookie,
    );
    expect(staleCreate.status).toBe(200);
    const staleId = (staleCreate.json.proposal as { proposal_id: string }).proposal_id;

    // Owner 先直接把 type 改为 pattern
    const advanceRes = await jsonRequest(
      app,
      "PATCH",
      apiPathHelpers.conceptById(conceptId),
      {
        name: "测试方法概念",
        type: "pattern",
        summary: "审批清空分类并修改简介。",
        key_points: ["核心要点"],
        expected_file_sha256: currentSha,
      },
      ownerCookie,
    );
    expect(advanceRes.status).toBe(200);
    const diskBeforeConflict = fs.readFileSync(
      path.join(vault.realDir, created.concept.note_path),
      "utf8",
    );

    const staleApprove = await jsonRequest(
      app,
      "POST",
      apiPathHelpers.governanceProposalApprove(staleId),
      { comment: "尝试审批过期冲突提案" },
      ownerCookie,
    );
    expect(staleApprove.status).toBe(409);
    expect((staleApprove.json.error as { code?: string } | undefined)?.code).toBe(
      "PROPOSAL_SUPERSEDED",
    );
    expect(fs.readFileSync(path.join(vault.realDir, created.concept.note_path), "utf8")).toBe(
      diskBeforeConflict,
    );
  });
});
