import { describe, expect, it } from "vitest";
import type { RuntimeDocument } from "../../src/core/read-model.js";
import type { PassageIndexRow } from "../../src/core/sqlite-passage-ops.js";
import { parsePassageQuery } from "../../src/domains/passages/query-terms.js";
import {
  compareScoredPassages,
  hasExactTokenMatch,
  scorePassageCandidate,
  slicePassageContent,
} from "../../src/domains/passages/ranking.js";

function makeDoc(markdown: string, relativePath = "notes/a.md"): RuntimeDocument {
  return {
    document: {
      document_id: "doc-1",
      source_root: "/vault",
      relative_path: relativePath,
      title: "A",
      content_hash: "h1",
      mount_status: "mounted",
      excluded_by_blacklist: false,
      author_user_id: "u1",
      updated_at: "2026-12-01T00:00:00Z",
    },
    content_markdown: markdown,
    pii_tagged: false,
    wikilinks: [],
  } as unknown as RuntimeDocument;
}

function makeRow(overrides: Partial<PassageIndexRow> = {}): PassageIndexRow {
  return {
    passage_id: "p-1",
    document_id: "doc-1",
    ordinal: 0,
    passage_kind: "prose",
    heading_path: [],
    block_id: null,
    start_line: 1,
    end_line: 1,
    char_count: 10,
    passage_hash: "ph1",
    anchors: {
      tags: [],
      codes: [],
      versions: [],
      wikilinks: [],
      project_scope: null,
    },
    event_date: null,
    ...overrides,
  };
}

describe("domains/passages/ranking (pure)", () => {
  it("slices passage content by 1-based line range and enforces exact token boundary", () => {
    expect(slicePassageContent("L1\r\nL2\r\nL3", 2, 3)).toBe("L2\nL3");
    expect(hasExactTokenMatch("error p18 in 1.12.5", "p18")).toBe(true);
    expect(hasExactTokenMatch("error p180 in 1.12.50", "p18")).toBe(false);
    expect(hasExactTokenMatch("error p180 in 1.12.50", "1.12.5")).toBe(false);
  });

  it("scores D4 tiers, filters low relaxed coverage, and sorts dated entries before undated", () => {
    const parsed = parsePassageQuery("缓存雪崩", false);
    const doc = makeDoc("缓存雪崩实战处理", "notes/b.md");
    const callout = scorePassageCandidate(
      makeRow({ passage_id: "p-c", passage_kind: "callout", event_date: "2026-10-01" }),
      -1,
      1,
      doc,
      parsed,
    );
    const quote = scorePassageCandidate(
      makeRow({ passage_id: "p-q", passage_kind: "blockquote", event_date: "2026-12-01" }),
      -2,
      1,
      doc,
      parsed,
    );
    const lowCov = scorePassageCandidate(
      makeRow({ passage_id: "p-l" }),
      -1,
      0.4,
      makeDoc("无关文本"),
      parsed,
    );

    expect(lowCov).toBeNull();
    expect(callout).not.toBeNull();
    expect(quote).not.toBeNull();
    expect([quote!, callout!].sort(compareScoredPassages).map((s) => s.record.passage_id)).toEqual([
      "p-c",
      "p-q",
    ]);
  });

  it("applies Latin relaxed coverage gate and stopword-free same_passage scoring without short-word false hits (#336)", () => {
    const parsed = parsePassageQuery("When did Caroline go to the LGBTQ support group?", false);

    // 命中全部实词（无停用词/问号干扰）应判为 same_passage
    const fullHit = scorePassageCandidate(
      makeRow({ passage_id: "p-full" }),
      -3,
      1,
      makeDoc("Caroline will go with friends to the LGBTQ support groups tomorrow."),
      parsed,
    );
    expect(fullHit?.record.match_mode).toBe("same_passage");

    // 宽松召回命中 3/5 实词（60% >= 40% 且 >= 2 词）保留并标 scattered
    const partialHit = scorePassageCandidate(
      makeRow({ passage_id: "p-part" }),
      -2,
      0.4,
      makeDoc("Caroline attended an LGBTQ support session yesterday."),
      parsed,
    );
    expect(partialHit).not.toBeNull();
    expect(partialHit?.record.match_mode).toBe("scattered");

    // 宽松召回仅命中 1/5 实词（20% < 40%）必须滤除噪声
    const noisyHit = scorePassageCandidate(
      makeRow({ passage_id: "p-noise" }),
      -1,
      0.4,
      makeDoc("Caroline bought coffee in the morning."),
      parsed,
    );
    expect(noisyHit).toBeNull();

    // 2 字符拉丁词（ai）按完整词边界匹配，不得误命中 email/air
    const aiParsed = parsePassageQuery("AI agent", false);
    const emailNoise = scorePassageCandidate(
      makeRow({ passage_id: "p-email" }),
      -1,
      0.4,
      makeDoc("Send an email about fresh air."),
      aiParsed,
    );
    expect(emailNoise).toBeNull();

    // snake_case 按 unicode61 边界拆分匹配，不把严格命中误降级或误杀
    const snakeParsed = parsePassageQuery("What is content hash?", false);
    const snakeHit = scorePassageCandidate(
      makeRow({ passage_id: "p-snake" }),
      -2,
      1,
      makeDoc("Store content_hash in sqlite."),
      snakeParsed,
    );
    expect(snakeHit?.record.match_mode).toBe("same_passage");
    expect(snakeHit?.coverage).toBe(1);

    const retryParsed = parsePassageQuery("How to configure retry?", false);
    const retryHit = scorePassageCandidate(
      makeRow({ passage_id: "p-retry" }),
      -1,
      0.4,
      makeDoc("Set max_retry in config."),
      retryParsed,
    );
    expect(retryHit).not.toBeNull();
    expect(retryHit?.coverage).toBe(0.5);

    // 反向 snake_case 查询命中空格/连字符正文同样对称匹配，纯下划线不空真放行
    const reverseSnakeParsed = parsePassageQuery("What is content_hash?", false);
    const reverseSnakeHit = scorePassageCandidate(
      makeRow({ passage_id: "p-rev-snake" }),
      -2,
      1,
      makeDoc("Store content hash in sqlite."),
      reverseSnakeParsed,
    );
    expect(reverseSnakeHit?.record.match_mode).toBe("same_passage");
    expect(reverseSnakeHit?.coverage).toBe(1);

    const underscoreOnlyParsed = parsePassageQuery("___ retry", false);
    const underscoreNoise = scorePassageCandidate(
      makeRow({ passage_id: "p-us" }),
      -1,
      0.4,
      makeDoc("Unrelated note without terms."),
      underscoreOnlyParsed,
    );
    expect(underscoreNoise).toBeNull();
  });
});
