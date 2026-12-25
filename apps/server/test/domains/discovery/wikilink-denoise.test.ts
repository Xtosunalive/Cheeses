import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  API_PATHS,
  type Concept,
  DEFAULT_DOMAIN_ID,
  type SourceDocument,
  apiPathHelpers,
} from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import { CommandService } from "../../../src/core/command.js";
import { sha256Hex } from "../../../src/core/loader-truth.js";
import type { RuntimeDocument } from "../../../src/core/read-model.js";
import { RemarkWikilinkDiscoverer } from "../../../src/domains/discovery/remark-wikilink-discoverer.js";
import { createDocumentLinkTargetPredicate } from "../../../src/domains/documents/document-link-predicate.js";
import { scanLibraryCore } from "../../../src/domains/documents/scan.js";

const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeVault(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

function makeDoc(
  id: string,
  relativePath: string,
  content: string,
  excludedByBlacklist = false,
): SourceDocument {
  const hash = sha256Hex(content);
  const now = "2026-12-25T00:00:00Z";
  return {
    id,
    relative_path: relativePath,
    title: path.posix.basename(relativePath, ".md"),
    content_hash: hash,
    acknowledged_hash: hash,
    status: "synced",
    source_root: "default",
    mount_status: "mounted",
    excluded_by_blacklist: excludedByBlacklist,
    ingested_at: now,
    acknowledged_at: now,
  };
}

function makeCertifiedConcept(
  id: string,
  name: string,
  evidence: Concept["evidence"] = [],
): Concept {
  return {
    id,
    domain_ids: [DEFAULT_DOMAIN_ID],
    name,
    aliases: [],
    summary: `${name} 简介`,
    key_points: [`${name} 要点`],
    properties: {},
    tags: [],
    evidence,
    certification: "certified",
    format_status: "valid",
    note_path: `concepts/${name}-${id}.md`,
    lifecycle: "active",
    ontology_version: 1,
  };
}

describe("AC-R4-12 / AC-R22-05: AST 双链去噪与文档互链消歧", () => {
  it("纯单测：过滤嵌入/子路径/代码块，同时保留精确偏移与行内代码忽略", () => {
    const discoverer = new RemarkWikilinkDiscoverer();
    const md = [
      "# 标题",
      "![[嵌入.md]] 与 [[#小节]] 与 [[文档#小节]] 与 [[文档#^block]]。",
      "行内代码 `[[行内假概念]]` 后接 [[现有笔记]]。",
      "```md",
      "[[代码块假概念]]",
      "```",
    ].join("\n");

    const links = discoverer.extractWikilinks(md);
    expect(links.map((l) => l.target)).toEqual(["现有笔记"]);
    expect(links[0]?.line).toBe(3);
    const expectedOffset = md.indexOf("[[现有笔记]]");
    expect(links[0]?.start_offset).toBe(expectedOffset);
    expect(links[0]?.end_offset).toBe(expectedOffset + "[[现有笔记]]".length);
  });

  it("纯单测：库内唯一 .md 不进 pending，重名歧义短名与排除目录不误绑不泄漏，已确认与行级消歧优先零回归", () => {
    const documentsById = new Map<string, RuntimeDocument>();
    const sourceMd = [
      "唯一目标：[[现有笔记]] 与 [[目录/现有笔记|显示名]]。",
      "重名短名：[[重名笔记]]。",
      "排除目录：[[私密笔记]] 与 [[excluded/私密笔记]]。",
      "同名概念优先：[[重叠概念]] 与 [[重名认证]]。",
      "真实候选：[[全新概念]]。",
    ].join("\n");

    const sourceDoc = makeDoc("doc-src", "notes/source.md", sourceMd);
    const uniqueDoc = makeDoc("doc-unique", "目录/现有笔记.md", "# 现有笔记");
    const dupA = makeDoc("doc-dup-a", "a/重名笔记.md", "# 重名A");
    const dupB = makeDoc("doc-dup-b", "b/重名笔记.md", "# 重名B");
    const excludedDoc = makeDoc("doc-excl", "excluded/私密笔记.md", "# 私密", true);
    const overlapDoc = makeDoc("doc-overlap", "notes/重叠概念.md", "# 重叠概念");

    for (const [doc, content] of [
      [sourceDoc, sourceMd],
      [uniqueDoc, "# 现有笔记"],
      [dupA, "# 重名A"],
      [dupB, "# 重名B"],
      [excludedDoc, "# 私密"],
      [overlapDoc, "# 重叠概念"],
    ] as const) {
      documentsById.set(doc.id, {
        document: doc,
        content_markdown: content,
        wikilinks: [],
      });
    }

    const certifiedOverlap = makeCertifiedConcept("c-overlap", "重叠概念");
    const certifiedDup1 = makeCertifiedConcept("c-dup-1", "重名认证", [
      {
        document_id: sourceDoc.id,
        relative_path: sourceDoc.relative_path,
        content_hash: sourceDoc.content_hash,
        locator: "L4",
        excerpt: "同名概念优先：[[重叠概念]] 与 [[重名认证]]。",
      },
    ]);
    const certifiedDup2 = makeCertifiedConcept("c-dup-2", "重名认证");

    const discoverer = new RemarkWikilinkDiscoverer();
    const predicate = createDocumentLinkTargetPredicate({
      documentsById,
      getOntology: () => ({ ignore_paths: [] }) as never,
    });
    const output = discoverer.discover({
      documents: [{ document: sourceDoc, content_markdown: sourceMd }],
      certifiedConcepts: [certifiedOverlap, certifiedDup1, certifiedDup2],
      decisions: [],
      isDocumentLinkTarget: predicate,
    });

    const pendingNames = output.pendingConcepts.map((p) => p.name).sort();
    // 唯一 .md「现有笔记」「目录/现有笔记」和已确认「重叠概念」「重名认证」都不应进 pending；
    // 重名歧义「重名笔记」、排除目录「私密笔记」「excluded/私密笔记」不误绑、不泄漏，仍进 pending。
    expect(pendingNames).toEqual(["excluded/私密笔记", "全新概念", "私密笔记", "重名笔记"]);

    const docResult = output.documents.get(sourceDoc.id)!;
    const certifiedIds = docResult.mentioned_concepts
      .filter((m) => m.kind === "certified")
      .map((m) => m.id)
      .sort();
    // 行级消歧（c-dup-1）与已确认概念（c-overlap）优先零回归
    expect(certifiedIds).toEqual(["c-dup-1", "c-overlap"]);
    const pendingMentionNames = docResult.mentioned_concepts
      .filter((m) => m.kind === "pending")
      .map((m) => m.name)
      .sort();
    expect(pendingMentionNames).toEqual(["excluded/私密笔记", "全新概念", "私密笔记", "重名笔记"]);
  });

  it("真入口冒烟：scanLibraryCore + GET /api/concepts/pending + GET /api/documents/:id 整链去噪且正反向引用零回归", async () => {
    const dir = makeVault("cheeses-w1-denoise-");
    fs.mkdirSync(path.join(dir, "notes/sub"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "notes/sub/现有笔记.md"),
      "# 现有笔记\n\n## 小节\n正文内容 ^blk1\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "notes/主笔记.md"),
      [
        "# 主笔记",
        "",
        "## 本节",
        "引用 [[#本节]]、[[现有笔记#小节]]、[[现有笔记#^blk1]]、![[sub/现有笔记.md]]。",
        "互链 [[现有笔记]] 与 [[notes/sub/现有笔记|别名]]。",
        "真实候选 [[领域事件]]。",
        "",
      ].join("\n"),
      "utf8",
    );

    const { app, services } = createApp({ libraryRealDir: dir, watcherEnabled: false });
    const command = new CommandService(dir, services.store);
    await scanLibraryCore(dir, services.store, command, services.discoverer);

    const mainDoc = services.store
      .listDocuments()
      .find((d) => d.document.relative_path === "notes/主笔记.md")!;
    const targetDoc = services.store
      .listDocuments()
      .find((d) => d.document.relative_path === "notes/sub/现有笔记.md")!;

    const pendingRes = await app.request(`${API_PATHS.CONCEPTS}?status=pending`);
    expect(pendingRes.status).toBe(200);
    const pendingBody = (await pendingRes.json()) as {
      items: Array<{ name: string }>;
      counts: { pending: number };
    };
    expect(pendingBody.counts.pending).toBe(1);
    expect(pendingBody.items.map((i) => i.name)).toEqual(["领域事件"]);

    const detailRes = await app.request(apiPathHelpers.documentById(mainDoc.document.id));
    expect(detailRes.status).toBe(200);
    const detailBody = (await detailRes.json()) as {
      mentioned_concepts: Array<{ kind: string; name: string }>;
      wikilinks: Array<{ target: string }>;
    };
    expect(detailBody.mentioned_concepts.map((m) => m.name)).toEqual(["领域事件"]);
    expect(detailBody.wikilinks.map((w) => w.target)).toEqual([
      "现有笔记",
      "notes/sub/现有笔记",
      "领域事件",
    ]);

    // 正反向引用零回归
    const incomingRes = await app.request(
      `${apiPathHelpers.documentReferences(targetDoc.document.id)}?direction=incoming`,
    );
    expect(incomingRes.status).toBe(200);
    const incomingBody = (await incomingRes.json()) as {
      occurrence_count: number;
      items: Array<{ document_id: string }>;
    };
    expect(incomingBody.occurrence_count).toBeGreaterThanOrEqual(4);
    expect(incomingBody.items.map((i) => i.document_id)).toEqual([mainDoc.document.id]);

    const outgoingRes = await app.request(
      `${apiPathHelpers.documentReferences(mainDoc.document.id)}?direction=outgoing`,
    );
    expect(outgoingRes.status).toBe(200);
    const outgoingBody = (await outgoingRes.json()) as {
      occurrence_count: number;
      items: Array<{ document_id: string }>;
    };
    expect(outgoingBody.occurrence_count).toBeGreaterThanOrEqual(4);
    expect(outgoingBody.items.map((i) => i.document_id)).toEqual([targetDoc.document.id]);
  });
});
