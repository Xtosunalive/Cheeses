import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  type ConceptDetailResponse,
  type ConceptWriteResponse,
  type DocumentDetailResponse,
  type ListConceptsResponse,
  type SearchResponse,
  apiPathHelpers,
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
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

describe("M6 homonym line disambiguation, 4-way grouping, and evidence aggregation", () => {
  it("allows homonymous concepts with short-ID filenames, binds L5/L20 separately, skips duplicate pending, and exposes ambiguous wikilinks", async () => {
    const { dir } = createTempVault();

    const lines = Array.from({ length: 32 }, (_, idx) => `第 ${idx + 1} 行普通说明。`);
    lines[0] = "# Token 同形异义测试文档";
    lines[4] = "大模型推理按 token 词元切分上下文并计费。";
    lines[19] = "接口鉴权在请求头携带 token 令牌完成身份校验。";
    lines[29] = "这里单独写一个未绑定的 [[token]] 双链与纯文本 token。";
    writeVaultFile(dir, "notes/token-doc.md", `${lines.join("\n")}\n`);

    const { app, services } = createApp({ libraryRealDir: dir });
    await services.system.initializeOnBoot();
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    const treeRes = await jsonRequest(app, "GET", API_PATHS.DOCUMENTS_TREE);
    expect(treeRes.status).toBe(200);
    const doc = (treeRes.json as { items: Array<{ id: string; content_hash: string }> }).items[0]!;

    // 1) Create first `token` concept bound to L5
    const firstRes = await jsonRequest(app, "POST", API_PATHS.CONCEPTS, {
      name: "token",
      summary: "大模型分词与计费的最小文本单元（词元）",
      key_points: ["按子词切分输入输出文本"],
      evidence: [
        {
          document_id: doc.id,
          relative_path: "notes/token-doc.md",
          content_hash: doc.content_hash,
          locator: "L5",
          excerpt: lines[4]!,
        },
      ],
    });
    expect(firstRes.status).toBe(200);
    const firstData = firstRes.json as ConceptWriteResponse;
    expect(firstData.concept.note_path).toBe("concepts/token.md");
    expect(firstData.duplicate_warning).toBeUndefined();

    // 2) Create second `token` concept bound to L20 -> 200 (not 422), short-ID filename + soft warning
    const secondRes = await jsonRequest(app, "POST", API_PATHS.CONCEPTS, {
      name: "token",
      summary: "HTTP 请求头中用于身份校验的安全凭证（令牌）",
      key_points: ["通常放在 Authorization Bearer 请求头中"],
      evidence: [
        {
          document_id: doc.id,
          relative_path: "notes/token-doc.md",
          content_hash: doc.content_hash,
          locator: "L20",
          excerpt: lines[19]!,
        },
      ],
    });
    expect(secondRes.status).toBe(200);
    const secondData = secondRes.json as ConceptWriteResponse;
    const expectedShortId = secondData.concept.id.replace(/-/g, "").slice(0, 8);
    expect(secondData.concept.note_path).toBe(`concepts/token-${expectedShortId}.md`);
    expect(secondData.duplicate_warning?.existing_concepts).toHaveLength(1);
    expect(secondData.duplicate_warning?.existing_concepts[0]).toMatchObject({
      id: firstData.concept.id,
      name: "token",
      match_type: "name",
    });

    // 3) Rescan -> wikilink discovery must NOT emit duplicate `pending` for [[token]]
    const scanRes = await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    expect(scanRes.status).toBe(200);
    expect((scanRes.json as { pending_count: number }).pending_count).toBe(0);

    // 4) Document detail exposes exact per-line bindings + ambiguous wikilink on L30
    const detailRes = await jsonRequest(app, "GET", apiPathHelpers.documentById(doc.id));
    expect(detailRes.status).toBe(200);
    const detail = detailRes.json as DocumentDetailResponse;
    expect(detail.line_bindings?.L5?.map((b) => b.concept_id)).toEqual([firstData.concept.id]);
    expect(detail.line_bindings?.L20?.map((b) => b.concept_id)).toEqual([secondData.concept.id]);
    expect(detail.line_bindings?.L30).toBeUndefined();
    expect(detail.ambiguous_wikilinks).toHaveLength(1);
    expect(detail.ambiguous_wikilinks?.[0]).toMatchObject({
      line: 30,
      target: "token",
    });
    expect(detail.ambiguous_wikilinks?.[0]?.candidates.map((c) => c.id).sort()).toEqual(
      [firstData.concept.id, secondData.concept.id].sort(),
    );

    // 5) ⌘K search returns both concepts with disambiguating summary snippets
    const searchRes = await jsonRequest(app, "GET", `${API_PATHS.SEARCH}?q=token&limit=10`);
    expect(searchRes.status).toBe(200);
    const searchData = searchRes.json as SearchResponse;
    expect(searchData.concepts).toHaveLength(2);
    const snippets = searchData.concepts.map((c) => c.snippet);
    expect(snippets.some((s) => s.includes("词元"))).toBe(true);
    expect(snippets.some((s) => s.includes("令牌"))).toBe(true);

    // 6) Deleting one short-ID concept file on disk leaves the other intact after rebuild
    fs.unlinkSync(path.join(dir, secondData.concept.note_path));
    const rebuildRes = await jsonRequest(app, "POST", API_PATHS.LIBRARY_REBUILD_INDEX);
    expect(rebuildRes.status).toBe(200);
    const listAfterDelete = await jsonRequest(app, "GET", API_PATHS.CONCEPTS);
    const listData = listAfterDelete.json as ListConceptsResponse;
    expect(listData.items.map((i) => i.id)).toEqual([firstData.concept.id]);
  });

  it("groups concepts across 4 dimensions (flat/domain/dir/file) and aggregates concept evidence by document sorted by line", async () => {
    const { dir } = createTempVault();

    writeVaultFile(dir, "root-note.md", "# 根文档\n说明 A\n");
    writeVaultFile(
      dir,
      "arch/kafka.md",
      "# Kafka\nL2\nL3\nL4\nL5 摘录\nL6\nL7\nL8\nL9\nL10 摘录\n",
    );

    const { app, services } = createApp({ libraryRealDir: dir });
    await services.system.initializeOnBoot();
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    const treeRes = await jsonRequest(app, "GET", API_PATHS.DOCUMENTS_TREE);
    const docs = (
      treeRes.json as { items: Array<{ id: string; relative_path: string; content_hash: string }> }
    ).items;
    const rootDoc = docs.find((d) => d.relative_path === "root-note.md")!;
    const kafkaDoc = docs.find((d) => d.relative_path === "arch/kafka.md")!;

    // Concept A spans 2 documents AND 2 lines in arch/kafka.md (inserted out of order: L10 then L5)
    const cARes = await jsonRequest(app, "POST", API_PATHS.CONCEPTS, {
      name: "Kafka",
      summary: "分布式事件流平台",
      key_points: ["支持高吞吐顺序写"],
      evidence: [
        {
          document_id: kafkaDoc.id,
          relative_path: kafkaDoc.relative_path,
          content_hash: kafkaDoc.content_hash,
          locator: "L10",
          excerpt: "L10 摘录",
        },
        {
          document_id: rootDoc.id,
          relative_path: rootDoc.relative_path,
          content_hash: rootDoc.content_hash,
          locator: "L2",
          excerpt: "说明 A",
        },
        {
          document_id: kafkaDoc.id,
          relative_path: kafkaDoc.relative_path,
          content_hash: kafkaDoc.content_hash,
          locator: "L5",
          excerpt: "L5 摘录",
        },
      ],
    });
    expect(cARes.status).toBe(200);
    const conceptA = (cARes.json as ConceptWriteResponse).concept;

    // Concept B has no source documents (standalone)
    const cBRes = await jsonRequest(app, "POST", API_PATHS.CONCEPTS, {
      name: "独立术语",
      summary: "没有关联原始文档的手建概念",
      key_points: ["独立存在"],
    });
    expect(cBRes.status).toBe(200);

    // 1) Concept detail aggregates evidence_by_document with ascending line order
    const detailRes = await jsonRequest(app, "GET", apiPathHelpers.conceptById(conceptA.id));
    expect(detailRes.status).toBe(200);
    const detail = detailRes.json as ConceptDetailResponse;
    expect(detail.evidence_by_document).toHaveLength(2);
    const kafkaGroup = detail.evidence_by_document?.find((g) => g.document_id === kafkaDoc.id);
    expect(kafkaGroup?.items.map((ev) => ev.locator)).toEqual(["L5", "L10"]);

    // 2) 4-way grouping on GET /api/concepts
    const flatRes = await jsonRequest(app, "GET", `${API_PATHS.CONCEPTS}?group_by=flat`);
    expect((flatRes.json as ListConceptsResponse).groups).toBeUndefined();
    expect((flatRes.json as ListConceptsResponse).counts.all).toBe(2);

    const domainRes = await jsonRequest(app, "GET", `${API_PATHS.CONCEPTS}?group_by=domain`);
    const domainData = domainRes.json as ListConceptsResponse;
    expect(domainData.groups).toHaveLength(1);
    expect(domainData.groups?.[0]?.label).toBe("默认知识域");
    expect(domainData.groups?.[0]?.count).toBe(2);

    const dirRes = await jsonRequest(app, "GET", `${API_PATHS.CONCEPTS}?group_by=dir`);
    const dirData = dirRes.json as ListConceptsResponse;
    expect(dirData.counts.all).toBe(2);
    expect(dirData.groups?.map((g) => g.label)).toEqual([
      "根目录",
      "arch/",
      "独立概念（无来源文档）",
    ]);
    // Kafka spans both root-note.md (根目录) and arch/kafka.md (arch/)
    expect(dirData.groups?.[0]?.items.map((i) => i.name)).toEqual(["Kafka"]);
    expect(dirData.groups?.[1]?.items.map((i) => i.name)).toEqual(["Kafka"]);
    expect(dirData.groups?.[2]?.items.map((i) => i.name)).toEqual(["独立术语"]);

    const fileRes = await jsonRequest(app, "GET", `${API_PATHS.CONCEPTS}?group_by=file`);
    const fileData = fileRes.json as ListConceptsResponse;
    expect(fileData.groups?.map((g) => g.label)).toEqual([
      "arch/kafka.md",
      "root-note.md",
      "独立概念（无来源文档）",
    ]);
  });
});
