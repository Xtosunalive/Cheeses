import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import {
  inspectDocumentDateSources,
  parseDocumentPassages,
} from "../../src/core/passage-parser.js";
import { SqliteIndexEngine } from "../../src/core/sqlite-engine.js";
import { buildFtsMatchExpression } from "../../src/core/sqlite-fts.js";

describe("M35 core/passage-parser", () => {
  it("extracts block_id, callout vs blockquote, heading_path, and explicit event_date", () => {
    const md = [
      "---",
      "project: CheesesCore",
      "date: 2026-11-18",
      "---",
      "",
      "# 缓存雪崩",
      "",
      "## 复盘",
      "",
      "我们在预热键过期时间上叠加了随机抖动。 ^jitter-fix",
      "",
      "> [!tip] 实践建议",
      "> 对热点键启用逻辑过期与单飞合并。",
      "",
      "> 教程摘录：缓存失效会导致大量请求打到数据库。",
    ].join("\n");

    const passages = parseDocumentPassages({
      documentId: "doc-1",
      relativePath: "notes/2025-01-01-cache.md",
      contentHash: "hash-1",
      markdown: md,
    });

    expect(passages).toHaveLength(3);
    expect(passages[0]).toMatchObject({
      passage_id: "doc-1:jitter-fix",
      passage_kind: "prose",
      block_id: "jitter-fix",
      heading_path: ["缓存雪崩", "复盘"],
      event_date: "2026-11-18",
      ordinal: 0,
    });
    expect(passages[0]?.anchors.project_scope).toBe("cheesescore");
    expect(passages[1]?.passage_kind).toBe("callout");
    expect(passages[2]?.passage_kind).toBe("blockquote");
    expect(passages[0]?.start_line).toBe(10);
  });

  it("normalizes codes/versions and filters stopwords, IPv4, dotted dates, and bare decimals", () => {
    const md = [
      "排查 Ｐ１８ 与 P180 问题，参考 v3.6.0 与 1.12.50，#缓存 #UTF8",
      "忽略格式词 UTF8 MP4 A4 Q1 ES6 HTTP2 与工单 31、IP 192.168.1.1、日期 2026.12.14、小数 3.8 和 5.0。",
      "关联 [[单飞请求合并|Singleflight]]。",
    ].join("\n");

    const passages = parseDocumentPassages({
      documentId: "doc-2",
      relativePath: "notes/plain.md",
      contentHash: "hash-2",
      markdown: md,
    });

    expect(passages).toHaveLength(1);
    const anchors = passages[0]!.anchors;
    expect(anchors.codes).toContain("p18");
    expect(anchors.codes).toContain("p180");
    expect(anchors.codes).not.toContain("utf8");
    expect(anchors.codes).not.toContain("mp4");
    expect(anchors.codes).not.toContain("q1");
    expect(anchors.codes).not.toContain("http2");
    expect(anchors.codes).not.toContain("31");
    expect(anchors.versions).toEqual(["v3.6.0", "1.12.50"]);
    expect(anchors.wikilinks).toEqual(["单飞请求合并"]);
    expect(anchors.tags).toContain("缓存");
    expect(passages[0]?.event_date).toBeNull();
    expect(anchors.project_scope).toBeNull();
  });

  it("#128：纯改名且正文未变时同步刷新文件名事件日期，移去日期后回退段内日期或未知，属性日期优先", () => {
    const vault = createTempVault();
    const engine = SqliteIndexEngine.open(vault.realDir);
    const body = "第一段无日期记录\n\n第二段包含段内日期 2026-03-10 的记录";
    const baseDoc = (relPath: string, md = body) => ({
      document: {
        id: "doc-rename-1",
        source_root: "notes",
        relative_path: relPath,
        title: relPath,
        content_hash: "same-hash",
        acknowledged_hash: "same-hash",
        status: "synced" as const,
        mount_status: "mounted" as const,
        excluded_by_blacklist: false,
        ingested_at: "2026-01-01T00:00:00Z",
        acknowledged_at: "2026-01-01T00:00:00Z",
        author_user_id: null,
      },
      content_markdown: md,
      wikilinks: [],
    });

    const qExpr = buildFtsMatchExpression("记录")!;
    const qFmExpr = buildFtsMatchExpression("正文记录")!;

    engine.writeDocument(baseDoc("notes/plain.md"));
    const pInit = [...engine.passages.iterateFts(qExpr)].sort((a, b) => a.ordinal - b.ordinal);
    expect(pInit.map((p) => p.event_date)).toEqual([null, "2026-03-10"]);

    // 回归 [硬伤-1]：文件名日期恰好等于已有段内日期时，原无日期段（NULL）也须刷新
    engine.writeDocument(baseDoc("notes/2026-03-10-plain.md"));
    const pSameAsBody = [...engine.passages.iterateFts(qExpr)].sort(
      (a, b) => a.ordinal - b.ordinal,
    );
    expect(pSameAsBody.map((p) => p.event_date)).toEqual(["2026-03-10", "2026-03-10"]);

    engine.writeDocument(baseDoc("notes/plain.md"));
    engine.passages.syncIncremental([baseDoc("notes/2026-03-10-plain.md")]);
    const pSameAsBodySync = [...engine.passages.iterateFts(qExpr)].sort(
      (a, b) => a.ordinal - b.ordinal,
    );
    expect(pSameAsBodySync.map((p) => p.event_date)).toEqual(["2026-03-10", "2026-03-10"]);

    engine.writeDocument(baseDoc("notes/2026-04-01-plain.md"));
    const pRenamed1 = [...engine.passages.iterateFts(qExpr)].sort((a, b) => a.ordinal - b.ordinal);
    expect(pRenamed1.map((p) => p.event_date)).toEqual(["2026-04-01", "2026-04-01"]);

    engine.passages.syncIncremental([baseDoc("notes/2026-05-02-plain.md")]);
    const pRenamed2 = [...engine.passages.iterateFts(qExpr)].sort((a, b) => a.ordinal - b.ordinal);
    expect(pRenamed2.map((p) => p.event_date)).toEqual(["2026-05-02", "2026-05-02"]);

    engine.writeDocument(baseDoc("notes/plain.md"));
    const pRemoved = [...engine.passages.iterateFts(qExpr)].sort((a, b) => a.ordinal - b.ordinal);
    expect(pRemoved.map((p) => p.event_date)).toEqual([null, "2026-03-10"]);

    const fmMd = "---\ndate: 2025-12-20\n---\n\n正文记录";
    expect(inspectDocumentDateSources(fmMd, "notes/2026-05-02-fm.md").fmDate).toBe("2025-12-20");
    engine.writeDocument(baseDoc("notes/2026-05-02-fm.md", fmMd));
    const pFm = [...engine.passages.iterateFts(qFmExpr)];
    expect(pFm.map((p) => p.event_date)).toEqual(["2025-12-20"]);
    engine.close();
  });
});
