import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  type ConceptDetailResponse,
  ConceptWakeupResponseSchema,
  type ConceptWriteResponse,
  type DocumentDetailResponse,
  apiPathHelpers,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { verifyWikiSources } from "../../src/core/loader-wiki-sources.js";

function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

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

describe("M34 #119: 历史推荐长行首次收录使用可核实原文", () => {
  it("长行行首/中/尾、短行与别名历史推荐首次收录成功，重复不误引，失配/伪造/越权拒写，历史摘录与综述闭环通过", async () => {
    const vault = createTempVault("cheeses-m34-119-");
    const pad =
      "这是一段用于构造超过两百字长行原文的背景描述内容，包含架构设计、边界条件、稳定性约束与工程验证细节。".repeat(
        3,
      );
    const lineStart = `知识底座架构${pad}结尾补充说明。`;
    const lineMiddle = `${pad}中间出现知识底座架构的讨论${pad}`;
    const lineEnd = `${pad}最终落脚到知识底座架构`;
    const lineShort = "短行对照：直接提及知识底座架构的精简记录。";
    const lineAlias = `${pad}这里只提到别名词条底座规范的长行记录${pad}`;

    expect(Array.from(lineMiddle).length).toBeGreaterThanOrEqual(246);

    writeVaultFile(vault.realDir, "notes/seed.md", "# 种子文档\n这是概念的初始来源文档。\n");
    writeVaultFile(vault.realDir, "notes/long-start.md", `# 行首\n${lineStart}\n`);
    writeVaultFile(vault.realDir, "notes/long-middle.md", `# 行中\n${lineMiddle}\n`);
    writeVaultFile(vault.realDir, "notes/long-end.md", `# 行尾\n${lineEnd}\n`);
    writeVaultFile(vault.realDir, "notes/short.md", `# 短行\n${lineShort}\n`);
    writeVaultFile(vault.realDir, "notes/alias.md", `# 别名\n${lineAlias}\n`);

    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    expect((await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN)).status).toBe(200);

    const seedDoc = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "notes/seed.md",
    )!.document;

    const createRes = await jsonRequest(app, "POST", API_PATHS.CONCEPTS, {
      name: "知识底座架构",
      aliases: ["底座规范"],
      summary: "用于验证历史推荐长行首次收录的概念。",
      key_points: ["核心要点"],
      evidence: [
        {
          document_id: seedDoc.id,
          relative_path: seedDoc.relative_path,
          content_hash: seedDoc.content_hash,
          locator: "L2",
          excerpt: "这是概念的初始来源文档。",
        },
      ],
    });
    expect(createRes.status).toBe(200);
    const created = createRes.json as unknown as ConceptWriteResponse;
    const conceptId = created.concept.id;
    let currentSha = created.file_sha256;

    const wakeupRes = await jsonRequest(app, "GET", apiPathHelpers.conceptWakeupById(conceptId));
    expect(wakeupRes.status).toBe(200);
    const wakeup = ConceptWakeupResponseSchema.strict().parse(wakeupRes.json);
    const byPath = new Map(wakeup.suggestions.map((s) => [s.relative_path, s]));

    const expectedLines = new Map<string, string>([
      ["notes/long-start.md", lineStart],
      ["notes/long-middle.md", lineMiddle],
      ["notes/long-end.md", lineEnd],
      ["notes/short.md", lineShort],
      ["notes/alias.md", lineAlias],
    ]);

    for (const [relPath, expectedLine] of expectedLines) {
      const suggestion = byPath.get(relPath);
      expect(suggestion).toBeDefined();
      const docDetail = (
        await jsonRequest(app, "GET", apiPathHelpers.documentById(suggestion!.document_id))
      ).json as unknown as DocumentDetailResponse;

      const adoptRes = await jsonRequest(app, "PATCH", apiPathHelpers.conceptById(conceptId), {
        name: "知识底座架构",
        aliases: ["底座规范"],
        summary: "用于验证历史推荐长行首次收录的概念。",
        key_points: ["核心要点"],
        append_evidence: {
          document_id: suggestion!.document_id,
          relative_path: suggestion!.relative_path,
          content_hash: docDetail.document.content_hash,
          locator: suggestion!.locator,
          excerpt: suggestion!.excerpt,
        },
        expected_file_sha256: currentSha,
      });
      expect(adoptRes.status).toBe(200);
      const updated = adoptRes.json as unknown as ConceptWriteResponse;
      currentSha = updated.file_sha256;
      const saved = updated.concept.evidence.find(
        (ev) => ev.document_id === suggestion!.document_id,
      );
      expect(saved?.excerpt).toBe(expectedLine);
    }

    // 重复内容不误引：再次追加同一长行证据不会产生重复条目
    const middleSuggestion = byPath.get("notes/long-middle.md")!;
    const middleDoc = (
      await jsonRequest(app, "GET", apiPathHelpers.documentById(middleSuggestion.document_id))
    ).json as unknown as DocumentDetailResponse;
    const countBeforeDup = (
      (await jsonRequest(app, "GET", apiPathHelpers.conceptById(conceptId)))
        .json as unknown as ConceptDetailResponse
    ).concept.evidence.length;
    const dupRes = await jsonRequest(app, "PATCH", apiPathHelpers.conceptById(conceptId), {
      name: "知识底座架构",
      aliases: ["底座规范"],
      summary: "用于验证历史推荐长行首次收录的概念。",
      key_points: ["核心要点"],
      append_evidence: {
        document_id: middleSuggestion.document_id,
        relative_path: middleSuggestion.relative_path,
        content_hash: middleDoc.document.content_hash,
        locator: middleSuggestion.locator,
        excerpt: middleSuggestion.excerpt,
      },
      expected_file_sha256: currentSha,
    });
    expect(dupRes.status).toBe(200);
    const dupUpdated = dupRes.json as unknown as ConceptWriteResponse;
    expect(dupUpdated.concept.evidence).toHaveLength(countBeforeDup);
    currentSha = dupUpdated.file_sha256;

    // 伪造/失配摘录拒写（422）且文件不变
    const conceptDiskBeforeForged = fs.readFileSync(
      path.join(vault.realDir, created.concept.note_path),
      "utf8",
    );
    const forgedRes = await jsonRequest(app, "PATCH", apiPathHelpers.conceptById(conceptId), {
      name: "知识底座架构",
      aliases: ["底座规范"],
      summary: "用于验证历史推荐长行首次收录的概念。",
      key_points: ["核心要点"],
      append_evidence: {
        document_id: middleSuggestion.document_id,
        relative_path: middleSuggestion.relative_path,
        content_hash: middleDoc.document.content_hash,
        locator: middleSuggestion.locator,
        excerpt: "这是一段伪造的不存在于原文中的摘录。",
      },
      expected_file_sha256: currentSha,
    });
    expect(forgedRes.status).toBe(422);
    expect(fs.readFileSync(path.join(vault.realDir, created.concept.note_path), "utf8")).toBe(
      conceptDiskBeforeForged,
    );

    // 后续综述来源核验闭环：同时包含本次收录的完整长行与历史已存裁切摘录均可通过 verifyWikiSources
    const detail = (await jsonRequest(app, "GET", apiPathHelpers.conceptById(conceptId)))
      .json as unknown as ConceptDetailResponse;
    expect(() => verifyWikiSources(vault.realDir, services.store, detail.concept)).not.toThrow();

    // 历史已存裁切摘录（带省略号）仍可通过 verifyWikiSources
    const clippedLegacyExcerpt = `…${lineMiddle.slice(10, 60)}…`;
    const legacyConcept = {
      ...detail.concept,
      evidence: [
        ...detail.concept.evidence,
        {
          document_id: middleSuggestion.document_id,
          relative_path: middleSuggestion.relative_path,
          content_hash: middleDoc.document.content_hash,
          locator: middleSuggestion.locator,
          excerpt:
            (await import("../../src/core/sqlite-fts.js")).locateInOriginalText(
              lineMiddle,
              "知识底座架构",
              ["知识底座架构"],
            )?.snippet ?? clippedLegacyExcerpt,
        },
      ],
    };
    expect(() => verifyWikiSources(vault.realDir, services.store, legacyConcept)).not.toThrow();
  });

  it("无权访问他人私有文档时拒写 403 且文件不变", async () => {
    const vault = createTempVault("cheeses-m34-119-auth-");
    writeVaultFile(vault.realDir, "notes/public.md", "# 公开\n公开概念来源。\n");
    writeVaultFile(vault.realDir, "users/alice/private.md", "# 私有\n私有长行包含目标概念。\n");

    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "required",
      bootstrapToken: "m34-auth-token",
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();

    const bootRes = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        bootstrap_token: "m34-auth-token",
        username: "alice",
        password: "Password123!",
        name: "Alice Owner",
      }),
    });
    expect(bootRes.status).toBe(200);
    const ownerCookie = extractCookie(bootRes);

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
    const bobId = (usersRes.json.users as Array<{ user_id: string; name: string }>).find(
      (u) => u.name === "Bob",
    )!.user_id;
    expect(
      (
        await jsonRequest(
          app,
          "POST",
          API_PATHS.ORG_ACCOUNTS,
          { user_id: bobId, username: "bob", password: "Password123!", system_role: "contributor" },
          ownerCookie,
        )
      ).status,
    ).toBe(200);
    const bobCookie = await login(app, "bob", "Password123!");

    expect(
      (await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN, undefined, ownerCookie)).status,
    ).toBe(200);
    const publicDoc = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "notes/public.md",
    )!.document;
    const privateDoc = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "users/alice/private.md",
    )!.document;

    const createRes = await jsonRequest(
      app,
      "POST",
      API_PATHS.CONCEPTS,
      {
        name: "目标概念",
        summary: "测试私有文档权限保护。",
        key_points: ["核心要点"],
        evidence: [
          {
            document_id: publicDoc.id,
            relative_path: publicDoc.relative_path,
            content_hash: publicDoc.content_hash,
            locator: "L2",
            excerpt: "公开概念来源。",
          },
        ],
      },
      ownerCookie,
    );
    expect(createRes.status).toBe(200);
    const created = createRes.json as unknown as ConceptWriteResponse;
    const diskBefore = fs.readFileSync(path.join(vault.realDir, created.concept.note_path), "utf8");

    const forbiddenRes = await jsonRequest(
      app,
      "PATCH",
      apiPathHelpers.conceptById(created.concept.id),
      {
        name: "目标概念",
        summary: "测试私有文档权限保护。",
        key_points: ["核心要点"],
        append_evidence: {
          document_id: privateDoc.id,
          relative_path: privateDoc.relative_path,
          content_hash: privateDoc.content_hash,
          locator: "L2",
          excerpt: "私有长行包含目标概念。",
        },
        expected_file_sha256: created.file_sha256,
      },
      bobCookie,
    );
    expect(forbiddenRes.status).toBe(403);
    expect(fs.readFileSync(path.join(vault.realDir, created.concept.note_path), "utf8")).toBe(
      diskBefore,
    );
  });
});
