import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  ApiErrorEnvelopeSchema,
  ConceptWriteResponseSchema,
  ScanLibraryResponseSchema,
  SearchResponseSchema,
  normalizeTerm,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

async function jsonRequest(
  app: ReturnType<typeof createApp>["app"],
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await app.request(urlPath, init);
  return { status: res.status, json: await res.json() };
}

describe("SPEC search.test.ts (GET /api/search ⌘K 聚合检索，contract 07 §2.2 / AC-R5-03)", () => {
  it("hits concept name CJK substring, alias, free-property value, and document body; honors limit; parses against SearchResponseSchema.strict()", async () => {
    const vault = createTempVault();
    writeVaultFile(
      vault.realDir,
      "notes/token.md",
      "# 词元笔记\n大模型按 token 切分词元，详见 [[词元]]。\n",
    );
    writeVaultFile(
      vault.realDir,
      "notes/jwt.md",
      "# 协议笔记\nJWT 协议规范文档，参考 RFC 7519。\n",
    );
    writeVaultFile(
      vault.realDir,
      "notes/history.md",
      "# 旧笔记\n早期词元化方案依赖上下文记忆，成本高昂。\n",
    );

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();

    const scan = ScanLibraryResponseSchema.parse(
      (await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN)).json,
    );
    expect(scan.scanned_docs).toBe(3);
    expect(scan.pending_count).toBe(1);

    // 1. Confirm the pending 词元 candidate under a new name carrying alias + property
    const confirmed = ConceptWriteResponseSchema.parse(
      (
        await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
          pending_key: normalizeTerm("词元"),
          name: "切分词元",
          aliases: ["子词单元"],
          summary: "大模型处理文本序列的最小切分单位。",
          key_points: ["按词元切分文本"],
          properties: { 领域: "NLP" },
        })
      ).json,
    );
    expect(confirmed.concept.name).toBe("切分词元");

    // 2. Two directly created concepts: one for alias/property hits, one to make `limit` observable
    const aliasConcept = ConceptWriteResponseSchema.parse(
      (
        await jsonRequest(app, "POST", API_PATHS.CONCEPTS, {
          name: "鉴权协议",
          aliases: ["授权协议"],
          summary: "令牌鉴权使用的开放协议标准。",
          key_points: ["携带令牌访问受保护资源"],
          properties: { 协议标准: "RFC 7519" },
        })
      ).json,
    );
    const secondNameConcept = ConceptWriteResponseSchema.parse(
      (
        await jsonRequest(app, "POST", API_PATHS.CONCEPTS, {
          name: "词元映射表",
          summary: "维护词元到标识符映射的对照表。",
          key_points: ["词元映射表随语料更新"],
        })
      ).json,
    );
    expect(aliasConcept.concept.name).toBe("鉴权协议");
    expect(secondNameConcept.concept.name).toBe("词元映射表");

    // 3. CJK substring query 「词元」 hits BOTH concept names (…切分词元 / 词元映射表) and both bodies
    const nameRes = await jsonRequest(
      app,
      "GET",
      `${API_PATHS.SEARCH}?q=${encodeURIComponent("词元")}`,
    );
    expect(nameRes.status).toBe(200);
    const nameSearch = SearchResponseSchema.strict().parse(nameRes.json);
    const nameHits = nameSearch.concepts.map((hit) => hit.name);
    expect(nameHits).toContain("切分词元");
    expect(nameHits).toContain("词元映射表");
    const segHit = nameSearch.concepts.find((hit) => hit.name === "切分词元");
    expect(segHit?.match_field).toBe("name");
    expect(segHit?.pending_key).toBeUndefined();
    const docPaths = nameSearch.documents.map((hit) => hit.relative_path);
    expect(docPaths).toContain("notes/token.md");
    expect(docPaths).toContain("notes/history.md");
    const tokenDocHit = nameSearch.documents.find((hit) => hit.relative_path === "notes/token.md");
    expect(tokenDocHit?.locator).toMatch(/^L\d+$/);
    expect(tokenDocHit?.snippet).toContain("词元");

    // 4. limit=1 caps both arrays even though more hits exist
    const limitRes = await jsonRequest(
      app,
      "GET",
      `${API_PATHS.SEARCH}?q=${encodeURIComponent("词元")}&limit=1`,
    );
    expect(limitRes.status).toBe(200);
    const limitSearch = SearchResponseSchema.strict().parse(limitRes.json);
    expect(limitSearch.concepts).toHaveLength(1);
    expect(limitSearch.documents).toHaveLength(1);

    // 5. Alias hit
    const aliasRes = await jsonRequest(
      app,
      "GET",
      `${API_PATHS.SEARCH}?q=${encodeURIComponent("授权协议")}`,
    );
    expect(aliasRes.status).toBe(200);
    const aliasSearch = SearchResponseSchema.strict().parse(aliasRes.json);
    const aliasHit = aliasSearch.concepts.find((hit) => hit.id === aliasConcept.concept.id);
    expect(aliasHit?.match_field).toBe("alias");
    expect(aliasHit?.snippet).toContain("授权协议");

    // 6. Free-property value hit (RFC 7519) + document body hit in the same response
    const propRes = await jsonRequest(
      app,
      "GET",
      `${API_PATHS.SEARCH}?q=${encodeURIComponent("RFC 7519")}`,
    );
    expect(propRes.status).toBe(200);
    const propSearch = SearchResponseSchema.strict().parse(propRes.json);
    const propHit = propSearch.concepts.find((hit) => hit.id === aliasConcept.concept.id);
    expect(propHit?.match_field).toBe("property");
    expect(propHit?.snippet).toContain("RFC 7519");
    const jwtDocHit = propSearch.documents.find((hit) => hit.relative_path === "notes/jwt.md");
    expect(jwtDocHit?.snippet).toContain("RFC 7519");
  });

  it("rejects empty and missing q with 422 VALIDATION_ERROR", async () => {
    const vault = createTempVault();
    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();

    for (const url of [`${API_PATHS.SEARCH}?q=`, API_PATHS.SEARCH]) {
      const res = await jsonRequest(app, "GET", url);
      expect(res.status).toBe(422);
      const envelope = ApiErrorEnvelopeSchema.parse(res.json);
      expect(envelope.error.code).toBe("VALIDATION_ERROR");
    }
  });
});
