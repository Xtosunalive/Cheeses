import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  API_PATHS,
  DocumentDetailResponseSchema,
  DocumentReferencesResponseSchema,
  DocumentsTreeResponseSchema,
  ListConceptsResponseSchema,
  SearchResponseSchema,
  apiPathHelpers,
  normalizeTerm,
} from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

/**
 * 文档详情 pending 候选投影（`ADR-071` 验收反馈修复）：
 * - 证据指向本文的持久化 `pendingConcepts`（AST 双链 / LLM 发现统一承载，契约 06 §5.1）
 *   必须并入 `GET /api/documents/:id` 的 `mentioned_concepts` 与 `line_bindings`，
 *   与文档列表 `pending_count`（tree.ts）同口径——否则列表报「待确认 N」而详情侧栏为空；
 * - 与 wikilink 在途候选按 `pending_key` 去重合并，不产重复行。
 */

const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createTempVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-doc-pending-"));
  fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
  tmpDirs.push(dir);
  return dir;
}

function writeDoc(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

describe("文档详情并入持久化 pending 候选（与列表 pending_count 同口径）", () => {
  it("LLM 发现候选进详情提及与行绑定、与 wikilink 在途候选按 key 去重、纯双链候选不受影响", async () => {
    const vaultDir = createTempVault();
    const lines = Array.from({ length: 12 }, (_, idx) => `第 ${idx + 1} 行普通说明。`);
    lines[0] = "# JWT 笔记";
    lines[5] = "相关背景见 [[JWT]] 双链。";
    lines[6] = "加密依赖 [[签名密钥]] 双链。";
    lines[7] = "这里只有纯文本提到散列函数，无双链。";
    fs.writeFileSync(path.join(vaultDir, "notes/jwt.md"), `${lines.join("\n")}\n`, "utf8");

    const { app, services } = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    const doc = services.store.listDocuments()[0]!;
    expect(doc.document.relative_path).toBe("notes/jwt.md");
    const evidenceBase = {
      document_id: doc.document.id,
      relative_path: doc.document.relative_path,
      content_hash: doc.document.content_hash,
    };

    // 1) LLM 发现候选：[[JWT]] 双链同 key（去重合并路径）
    services.store.upsertPendingConcept({
      pending_key: normalizeTerm("JWT"),
      origin: "llm_discovery",
      run_id: "run-1",
      name: "JWT",
      certification: "pending",
      draft_summary: "无状态令牌的传输凭证。",
      evidence: [{ ...evidenceBase, locator: "L6", excerpt: lines[5]! }],
    });
    // 2) LLM 发现候选：仅纯文本提及、无双链（纯 store 注入路径）
    services.store.upsertPendingConcept({
      pending_key: normalizeTerm("散列函数"),
      origin: "llm_discovery",
      run_id: "run-1",
      name: "散列函数",
      certification: "pending",
      draft_summary: "把任意输入映射为定长摘要的函数。",
      evidence: [{ ...evidenceBase, locator: "L8", excerpt: lines[7]! }],
    });

    // 文档列表口径：2 个持久化候选 + [[签名密钥]] 在途候选 = 3
    const treeRes = await app.request(API_PATHS.DOCUMENTS_TREE);
    expect(treeRes.status).toBe(200);
    const tree = (await treeRes.json()) as { items: Array<{ id: string; pending_count: number }> };
    expect(tree.items[0]!.pending_count).toBe(3);

    const detailRes = await app.request(apiPathHelpers.documentById(doc.document.id));
    expect(detailRes.status).toBe(200);
    const detail = DocumentDetailResponseSchema.parse(await detailRes.json());

    const pendingMentions = detail.mentioned_concepts.filter((m) => m.kind === "pending");
    expect(pendingMentions.map((m) => m.name).sort()).toEqual(["JWT", "散列函数", "签名密钥"]);

    // 去重合并：[[JWT]] 在途候选与持久化候选只产一行，证据行号合并且简介来自 draft_summary
    const jwt = pendingMentions.find((m) => m.name === "JWT")!;
    expect(detail.mentioned_concepts.filter((m) => m.name === "JWT")).toHaveLength(1);
    expect(jwt.pending_key).toBe(normalizeTerm("JWT"));
    expect(jwt.lines).toEqual([6]);
    expect(jwt.evidence_lines).toEqual([6]);
    expect(jwt.summary).toBe("无状态令牌的传输凭证。");

    // 行绑定：L6 证据绑定、L7 双链在途、L8 纯 store 注入
    expect(detail.line_bindings?.L6?.some((b) => b.pending_key === normalizeTerm("JWT"))).toBe(
      true,
    );
    expect(detail.line_bindings?.L7?.some((b) => b.pending_key === normalizeTerm("签名密钥"))).toBe(
      true,
    );
    const hashBinding = detail.line_bindings?.L8?.find(
      (b) => b.pending_key === normalizeTerm("散列函数"),
    );
    expect(hashBinding?.match_source).toBe("evidence");
    expect(hashBinding?.matched_terms).toEqual(["散列函数"]);
  });
});

describe("文档标题双链", () => {
  it("keeps distinct excluded paths as vetoes and limits YAML matches to bare targets", async () => {
    const vaultDir = createTempVault();
    writeDoc(vaultDir, "A B/x.md", "---\ntitle: 手册\n---\n# 当前流程");
    writeDoc(vaultDir, "notes/source.md", "[[手册]] [[手册.md]] [[手册#步骤]] [[x.md]]");
    const { app, services } = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
    const scan = async () => {
      expect((await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" })).status).toBe(200);
    };
    await scan();
    const source = services.store.getDocumentByRelPath("notes/source.md")!.document;
    const links = async () => {
      const response = await app.request(apiPathHelpers.documentById(source.id));
      return DocumentDetailResponseSchema.parse(await response.json()).document_links!;
    };
    const first = await links();
    writeDoc(vaultDir, "A  B/x.md", "---\ntitle: 手册\n---\n# 旧流程");
    await scan();
    expect((await links())[0]?.status).toBe("ambiguous");
    const ignored = await app.request(API_PATHS.SETTINGS_IGNORE_PATHS, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path_prefix: "A  B" }),
    });
    expect(ignored.status).toBe(200);
    expect.soft((await links())[0]?.status).toBe("ambiguous");
    expect(first.map((link) => link.status)).toEqual([
      "resolved",
      "unresolved",
      "unresolved",
      "resolved",
    ]);
  });
});

describe("文档标题更新与排除", () => {
  it("resolves bare title wikilinks without changing stored titles or explicit-path rules", async () => {
    const vaultDir = createTempVault();
    writeDoc(
      vaultDir,
      "ops/gray.md",
      "---\ntitle: 灰度发布手册\n---\n\n# 2026 发布指南\n\n正式发布流程。",
    );
    writeDoc(vaultDir, "notes/scene.md", "# 现场记录\n\n按 [[灰度发布手册]] 执行。");
    const { app, services } = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
    const scan = async () => {
      const response = await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" });
      expect(response.status).toBe(200);
    };
    await scan();

    const targetDoc = services.store.getDocumentByRelPath("ops/gray.md")!.document;
    const sourceDoc = services.store.getDocumentByRelPath("notes/scene.md")!.document;
    expect(targetDoc.title).toBe("2026 发布指南");
    const pending = async () => {
      const response = await app.request(`${API_PATHS.CONCEPTS}?status=pending`);
      expect(response.status).toBe(200);
      return ListConceptsResponseSchema.parse(await response.json()).items;
    };
    expect(await pending()).toEqual([]);
    const tree = DocumentsTreeResponseSchema.parse(
      await (await app.request(API_PATHS.DOCUMENTS_TREE)).json(),
    );
    expect(tree.items.find((item) => item.id === sourceDoc.id)?.pending_count).toBe(0);
    const search = await app.request(`${API_PATHS.SEARCH}?q=${encodeURIComponent("灰度发布手册")}`);
    expect(SearchResponseSchema.parse(await search.json()).concepts).toEqual([]);
    const card = await app.request(
      apiPathHelpers.conceptPendingByKey(normalizeTerm("灰度发布手册")),
    );
    expect(card.status).toBe(404);

    const detail = DocumentDetailResponseSchema.parse(
      await (await app.request(apiPathHelpers.documentById(sourceDoc.id))).json(),
    );
    expect(detail.mentioned_concepts).toEqual([]);
    expect(detail.document_links?.[0]).toMatchObject({
      status: "resolved",
      target_document_id: targetDoc.id,
      target_title: "2026 发布指南",
    });
    const references = DocumentReferencesResponseSchema.parse(
      await (
        await app.request(`${apiPathHelpers.documentReferences(targetDoc.id)}?direction=incoming`)
      ).json(),
    );
    expect(references.occurrence_count).toBe(1);

    writeDoc(
      vaultDir,
      "duplicate/gray.md",
      "---\ntitle: 灰度发布手册\n---\n\n# 历史发布指南\n\n旧流程。",
    );
    writeDoc(
      vaultDir,
      "notes/explicit.md",
      "# 明确路径\n\n仍可打开 [[ops/gray]] 与重名 [[灰度发布手册]]。",
    );
    await scan();
    expect(await pending()).toMatchObject([{ name: "灰度发布手册" }]);
    const explicitDoc = services.store.getDocumentByRelPath("notes/explicit.md")!.document;
    const duplicateDetail = DocumentDetailResponseSchema.parse(
      await (await app.request(apiPathHelpers.documentById(explicitDoc.id))).json(),
    );
    expect(duplicateDetail.document_links?.[0]).toMatchObject({
      status: "resolved",
      target_document_id: targetDoc.id,
    });
    expect(duplicateDetail.document_links?.[1]).toMatchObject({
      status: "ambiguous",
      target_document_id: null,
    });

    const ignore = await app.request(API_PATHS.SETTINGS_IGNORE_PATHS, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path_prefix: "duplicate" }),
    });
    expect(ignore.status).toBe(200);
    const oldId = services.store.getDocumentByRelPath("duplicate/gray.md")!.document.id;
    fs.renameSync(
      path.join(vaultDir, "duplicate/gray.md"),
      path.join(vaultDir, "duplicate/old.md"),
    );
    for (let pass = 0; pass < 3; pass++) {
      if (pass === 1)
        writeDoc(vaultDir, "duplicate/old.md", "---\ntitle: 已修改\n---\n# 历史发布指南");
      await scan();
      expect(services.store.getDocumentByRelPath("duplicate/old.md")?.document.id).toBe(oldId);
      const incoming = await app.request(
        `${apiPathHelpers.documentReferences(targetDoc.id)}?direction=incoming`,
      );
      expect(DocumentReferencesResponseSchema.parse(await incoming.json()).occurrence_count).toBe(
        1,
      );
      const afterIgnore = DocumentDetailResponseSchema.parse(
        await (await app.request(apiPathHelpers.documentById(explicitDoc.id))).json(),
      );
      expect(afterIgnore.document_links?.[1]).toMatchObject({
        status: "ambiguous",
        target_document_id: null,
        target_title: null,
        target_relative_path: null,
      });
      expect(await pending()).toEqual([]);
    }
  });
});
