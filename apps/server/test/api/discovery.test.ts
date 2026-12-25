import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type Concept,
  DEFAULT_DOMAIN_ID,
  type DecisionEntry,
  type SourceDocument,
  normalizeTerm,
} from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { sha256Hex } from "../../src/core/loader-truth.js";
import { buildRejectionDecision } from "../../src/core/normalize.js";
import { RemarkWikilinkDiscoverer } from "../../src/domains/discovery/remark-wikilink-discoverer.js";

const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeDoc(id: string, relativePath: string, content: string): SourceDocument {
  const hash = sha256Hex(content);
  const now = "2026-12-02T12:00:00Z";
  return {
    id,
    relative_path: relativePath,
    title: relativePath,
    content_hash: hash,
    acknowledged_hash: hash,
    status: "synced",
    source_root: "default",
    mount_status: "mounted",
    excluded_by_blacklist: false,
    ingested_at: now,
    acknowledged_at: now,
  };
}

function makeCertifiedConcept(id: string, name: string, aliases: string[] = []): Concept {
  return {
    id,
    domain_ids: [DEFAULT_DOMAIN_ID],
    name,
    aliases,
    summary: `${name} 简介`,
    key_points: [`${name} 要点`],
    properties: {},
    tags: [],
    evidence: [],
    certification: "certified",
    format_status: "valid",
    note_path: `concepts/${name}.md`,
    lifecycle: "active",
    ontology_version: 1,
  };
}

describe("domains/discovery RemarkWikilinkDiscoverer", () => {
  const discoverer = new RemarkWikilinkDiscoverer();

  it("extracts Chinese [[双链]] and [[目标|别名]] with exact line numbers and <= 300 char excerpts", () => {
    const longSuffix = "说明文字".repeat(90); // 360 chars
    const markdown = [
      "# 消息系统笔记",
      "系统采用 [[Apache Kafka|卡夫卡]] 搭配 [[死信队列]] 进行削峰。",
      "> 引用块中的 [[分区再平衡]] 与 **[[顺序写盘|顺序 IO]]**。",
      `- 列表项超长行：[[背压控制]] ${longSuffix}`,
    ].join("\n");

    const links = discoverer.extractWikilinks(markdown);
    expect(links).toHaveLength(5);

    expect(links[0]).toMatchObject({
      raw: "[[Apache Kafka|卡夫卡]]",
      target: "Apache Kafka",
      alias: "卡夫卡",
      line: 2,
    });
    expect(links[1]).toMatchObject({
      raw: "[[死信队列]]",
      target: "死信队列",
      line: 2,
    });
    expect(links[1]?.alias).toBeUndefined();
    expect(links[2]).toMatchObject({
      target: "分区再平衡",
      line: 3,
    });
    expect(links[3]).toMatchObject({
      target: "顺序写盘",
      alias: "顺序 IO",
      line: 3,
    });
    expect(links[4]).toMatchObject({
      target: "背压控制",
      line: 4,
    });
    expect(Array.from(links[4]!.excerpt).length).toBeLessThanOrEqual(300);
  });

  it("strictly skips fenced code blocks, tilde blocks, indented code blocks, and inline code spans", () => {
    const markdown = [
      "# 代码块屏蔽测试",
      "行内代码 `[[行内假示例]]` 不应被提取，但 [[真实概念]] 应该提取。",
      "",
      "```markdown",
      "这里演示双链语法 [[围栏假示例]] 和 [[另一个假示例|别名]]。",
      "```",
      "",
      "~~~text",
      "波浪线代码块中的 [[波浪线假示例]] 也必须忽略。",
      "~~~",
      "",
      "    缩进代码块中的 [[缩进假示例]] 同样忽略。",
      "",
      "正文末尾提及 [[末尾真实概念|别名]]。",
    ].join("\n");

    const links = discoverer.extractWikilinks(markdown);
    expect(links.map((l) => l.target)).toEqual(["真实概念", "末尾真实概念"]);
    expect(links.map((l) => l.line)).toEqual([2, 14]);
  });

  it("matches certified concepts by name/aliases, filters rejected decisions, and NEVER produces co-occurrence relations", () => {
    const note1 = [
      "# 笔记一",
      "生产环境使用 [[Kafka]]（别名命中）与 [[死信队列]] 处理异常，顺带提了 [[测试噪音词]]。",
      "同时在同一行提到 [[幂等消费]]。",
    ].join("\n");
    const note2 = [
      "# 笔记二",
      "另一篇文档也引用了 [[死信队列|DLQ]] 与 [[  APACHE kafka  ]]。",
    ].join("\n");

    const doc1 = makeDoc("doc-1", "notes/note1.md", note1);
    const doc2 = makeDoc("doc-2", "notes/note2.md", note2);
    const kafkaConcept = makeCertifiedConcept("c-kafka", "Apache Kafka", ["Kafka"]);

    const decisions: DecisionEntry[] = [
      buildRejectionDecision("测试噪音词", doc1.id, doc1.content_hash),
    ];

    const output = discoverer.discover({
      documents: [
        { document: doc1, content_markdown: note1 },
        { document: doc2, content_markdown: note2 },
      ],
      certifiedConcepts: [kafkaConcept],
      decisions,
    });

    // Strictly only `documents` and `pendingConcepts` — zero co-occurrence relations
    expect(Object.keys(output).sort()).toEqual(["documents", "pendingConcepts"]);

    // Certified Kafka (via alias & case-insensitive name) must NOT appear as pending;
    // Rejected 测试噪音词 must NOT appear as pending.
    expect(output.pendingConcepts.map((p) => p.pending_key)).toEqual(
      [normalizeTerm("死信队列"), normalizeTerm("幂等消费")].sort(),
    );

    const dlqPending = output.pendingConcepts.find(
      (p) => p.pending_key === normalizeTerm("死信队列"),
    )!;
    expect(dlqPending.evidence).toHaveLength(2);
    expect(dlqPending.evidence.map((e) => `${e.relative_path}:${e.locator}`)).toEqual([
      "notes/note1.md:L2",
      "notes/note2.md:L2",
    ]);

    // Check per-document mentions
    const doc1Mentions = output.documents.get(doc1.id)!.mentioned_concepts;
    expect(doc1Mentions.some((m) => m.kind === "certified" && m.id === "c-kafka")).toBe(true);
    expect(doc1Mentions.some((m) => m.name === "测试噪音词")).toBe(false);

    const doc2Mentions = output.documents.get(doc2.id)!.mentioned_concepts;
    expect(doc2Mentions.some((m) => m.kind === "certified" && m.id === "c-kafka")).toBe(true);
  });

  it("skips embeds and # subpath wikilinks without shifting subsequent offsets", () => {
    const markdown = "![[嵌入.md]] [[#小节]] [[文档#小节]] [[文档#^block]] 之后是 [[真实概念]]。";
    const links = discoverer.extractWikilinks(markdown);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      raw: "[[真实概念]]",
      target: "真实概念",
      line: 1,
    });
    const expectedOffset = markdown.indexOf("[[真实概念]]");
    expect(links[0]?.start_offset).toBe(expectedOffset);
    expect(links[0]?.end_offset).toBe(expectedOffset + "[[真实概念]]".length);
    expect(links[0]?.column).toBe(expectedOffset + 1);
  });

  it("AC-R6-05: retired GET /api/concepts/:id/wakeup returns 404", async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-wakeup-404-")));
    tmpDirs.push(dir);
    const { app } = createApp({ libraryRealDir: dir, watcherEnabled: false });
    const res = await app.request("/api/concepts/c-any/wakeup");
    expect(res.status).toBe(404);
  });
});
