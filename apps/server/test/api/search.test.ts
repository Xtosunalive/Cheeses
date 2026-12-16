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

  it("M35：仅文件名命中的《蓝色便签》回源未分词原始路径且不伪造行号，原段检索不造行", async () => {
    const vault = createTempVault();
    writeVaultFile(vault.realDir, "随记/蓝色便签.md", "胶卷已送洗");
    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);

    const res = await jsonRequest(
      app,
      "GET",
      `${API_PATHS.SEARCH}?q=${encodeURIComponent("蓝色便签")}`,
    );
    expect(res.status).toBe(200);
    const parsed = SearchResponseSchema.strict().parse(res.json);
    expect(parsed.documents).toHaveLength(1);
    expect(parsed.documents[0]?.relative_path).toBe("随记/蓝色便签.md");
    expect(parsed.documents[0]?.title).toBe("蓝色便签");
    expect(parsed.documents[0]?.locator).toBeUndefined();
    expect(parsed.documents_total).toBe(1);

    const passageRes = await jsonRequest(
      app,
      "GET",
      `${API_PATHS.PASSAGES_SEARCH}?q=${encodeURIComponent("蓝色便签")}`,
    );
    expect(passageRes.status).toBe(200);
    expect((passageRes.json as { items: unknown[]; total: number }).items).toEqual([]);
  });

  it("M35：文档与概念按类别独立续读、游标不泄露本机路径（#130）、索引变动后旧游标失效", async () => {
    const vault = createTempVault();
    for (let i = 1; i <= 5; i++) {
      writeVaultFile(vault.realDir, `notes/doc-${i}.md`, `排练厅巡检记录第 ${i} 份`);
    }
    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);

    const p1Res = await jsonRequest(
      app,
      "GET",
      `${API_PATHS.SEARCH}?q=${encodeURIComponent("排练厅")}&scope=documents&limit=2`,
    );
    expect(p1Res.status).toBe(200);
    const p1 = SearchResponseSchema.strict().parse(p1Res.json);
    expect(p1.concepts).toEqual([]);
    expect(p1.documents).toHaveLength(2);
    expect(p1.documents_total).toBe(5);
    expect(p1.documents_next_cursor).toBeTruthy();

    // 游标载荷仅含注册库 ID，不含本机磁盘路径
    const decodedCursor = Buffer.from(p1.documents_next_cursor!, "base64url").toString("utf8");
    const cursorPayload = JSON.parse(decodedCursor) as { library_id: string };
    expect(cursorPayload.library_id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(decodedCursor).not.toContain(vault.realDir);

    const p2Res = await jsonRequest(
      app,
      "GET",
      `${API_PATHS.SEARCH}?q=${encodeURIComponent("排练厅")}&scope=documents&limit=2&cursor=${encodeURIComponent(p1.documents_next_cursor!)}`,
    );
    const p2 = SearchResponseSchema.strict().parse(p2Res.json);
    expect(p2.documents).toHaveLength(2);
    expect(p2.documents_next_cursor).toBeTruthy();

    const p3Res = await jsonRequest(
      app,
      "GET",
      `${API_PATHS.SEARCH}?q=${encodeURIComponent("排练厅")}&scope=documents&limit=2&cursor=${encodeURIComponent(p2.documents_next_cursor!)}`,
    );
    const p3 = SearchResponseSchema.strict().parse(p3Res.json);
    expect(p3.documents).toHaveLength(1);
    expect(p3.documents_next_cursor).toBeNull();

    const allIds = [...p1.documents, ...p2.documents, ...p3.documents].map((d) => d.id);
    expect(new Set(allIds).size).toBe(5);

    // 更换索引批次后旧游标失效并提示重查
    services.store.setLastSyncedAt("2099-01-01T00:00:00.000Z");
    const staleRes = await jsonRequest(
      app,
      "GET",
      `${API_PATHS.SEARCH}?q=${encodeURIComponent("排练厅")}&scope=documents&limit=2&cursor=${encodeURIComponent(p1.documents_next_cursor!)}`,
    );
    const stale = SearchResponseSchema.strict().parse(staleRes.json);
    expect(stale.cursor_invalidated).toBe(true);
    expect(stale.documents).toEqual([]);
    expect(stale.documents_next_cursor).toBeNull();
  });

  it("F3（AC-R21-01）：精确编号/版本（P18/P180、1.12.5/1.12.50）在标题、正文、不同先后、仅长编号与跨页下均不混错，且保留普通前缀召回", async () => {
    const vault = createTempVault();
    // 故意先写长编号再写短编号，覆盖标题、正文、仅文件名命中以及多篇跨页
    writeVaultFile(vault.realDir, "notes/01-故障 P180.md", "# 故障 P180\n\n处理 P180 超时。\n");
    writeVaultFile(vault.realDir, "notes/02-故障 P18.md", "# 故障 P18\n\n处理 P18 电源。\n");
    writeVaultFile(
      vault.realDir,
      "notes/03-正文含 P18.md",
      "# 巡检记录\n\n先记 P180，\n再定位 P18 复现。\n",
    );
    writeVaultFile(vault.realDir, "notes/04-故障 1.12.50.md", "# 升级 1.12.50\n\n回滚 1.12.50。\n");
    writeVaultFile(vault.realDir, "notes/05-故障 1.12.5.md", "# 升级 1.12.5\n\n验证 1.12.5。\n");
    writeVaultFile(vault.realDir, "notes/06-only-long-code.md", "# 仅长编号\n\n只有 Q990 记录。\n");
    writeVaultFile(vault.realDir, "notes/07-prefix-normal.md", "# 词元化说明\n\n普通前缀保留。\n");

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);

    // 1) P18：shortcut (default scope) 与 scope=documents 均不混入 P180，且正文定位落到 P18 所在行
    const p18Quick = SearchResponseSchema.strict().parse(
      (await jsonRequest(app, "GET", `${API_PATHS.SEARCH}?q=P18`)).json,
    );
    expect(p18Quick.documents.map((d) => d.relative_path).sort()).toEqual([
      "notes/02-故障 P18.md",
      "notes/03-正文含 P18.md",
    ]);
    const bodyDoc = p18Quick.documents.find((d) => d.relative_path === "notes/03-正文含 P18.md");
    expect(bodyDoc?.locator).toBe("L4");

    // 2) P18 跨页续读（limit=1）：两页总数=2，不混入 P180
    const p18Page1 = SearchResponseSchema.strict().parse(
      (await jsonRequest(app, "GET", `${API_PATHS.SEARCH}?q=P18&scope=documents&limit=1`)).json,
    );
    expect(p18Page1.documents_total).toBe(2);
    expect(p18Page1.documents).toHaveLength(1);
    expect(p18Page1.documents_next_cursor).toBeTruthy();
    const p18Page2 = SearchResponseSchema.strict().parse(
      (
        await jsonRequest(
          app,
          "GET",
          `${API_PATHS.SEARCH}?q=P18&scope=documents&limit=1&cursor=${encodeURIComponent(p18Page1.documents_next_cursor!)}`,
        )
      ).json,
    );
    expect(p18Page2.documents).toHaveLength(1);
    expect(p18Page2.documents_next_cursor).toBeNull();
    expect(
      [...p18Page1.documents, ...p18Page2.documents].map((d) => d.relative_path).sort(),
    ).toEqual(["notes/02-故障 P18.md", "notes/03-正文含 P18.md"]);

    // 3) 1.12.5 不混入 1.12.50（默认入口与文档栏一致）
    const verQuick = SearchResponseSchema.strict().parse(
      (await jsonRequest(app, "GET", `${API_PATHS.SEARCH}?q=1.12.5`)).json,
    );
    expect(verQuick.documents.map((d) => d.relative_path)).toEqual(["notes/05-故障 1.12.5.md"]);
    const verScoped = SearchResponseSchema.strict().parse(
      (await jsonRequest(app, "GET", `${API_PATHS.SEARCH}?q=1.12.5&scope=documents`)).json,
    );
    expect(verScoped.documents.map((d) => d.relative_path)).toEqual(["notes/05-故障 1.12.5.md"]);

    // 4) 仅存在长编号 Q990 时，搜 Q99 不得误命中
    const onlyLong = SearchResponseSchema.strict().parse(
      (await jsonRequest(app, "GET", `${API_PATHS.SEARCH}?q=Q99&scope=documents`)).json,
    );
    expect(onlyLong.documents).toEqual([]);
    expect(onlyLong.documents_total).toBe(0);

    // 5) 普通非编号前缀词仍保留前缀召回（词元 -> 词元化）
    const normalPrefix = SearchResponseSchema.strict().parse(
      (
        await jsonRequest(
          app,
          "GET",
          `${API_PATHS.SEARCH}?q=${encodeURIComponent("词元")}&scope=documents`,
        )
      ).json,
    );
    expect(normalPrefix.documents.map((d) => d.relative_path)).toEqual([
      "notes/07-prefix-normal.md",
    ]);
  });
});
