import { describe, expect, it } from "vitest";
import type { RuntimeDocument } from "../../../src/core/read-model.js";
import type { PassageFtsHitRow } from "../../../src/core/sqlite-passage-ops.js";
import type { EvidenceRecallDeps } from "../../../src/domains/documents/evidence-recall.js";
import {
  EVIDENCE_RECALL_PARAMS,
  buildEvidenceStartInputs,
  splitIntoSentences,
} from "../../../src/domains/documents/evidence-recall.js";

/**
 * v3.7 W3 F2 候选证据召回单元回归（UI-R24-01 / UI-R24-05 / AC-R24-02）：
 * - 句切（句号/全半角逗号/问叹号/换行）、去空去重、按出现顺序限量；
 * - **每起点一份独立输入**：起点片段（变更段优先）+ 跨篇按检索名次轮流取 ≤6 条命中
 *   （含自身 ≤9 段）；六篇无项目字段样本：从《复查》短句命中全部 6 篇；
 * - 显式项目冲突剔除、无项目起点不引入显式项目命中；起点无真实片段登记跳过；
 * - 隐藏文档命中剔除；未登记为片段的命中丢弃（不伪造身份）；已有组 ID 随单元带回。
 * 检索走真实 `recallAndMergePassages` 内核（内存 FTS 桶替身），评分排序逻辑不变。
 */

function makeDoc(id: string, content: string): RuntimeDocument {
  return {
    document: {
      id,
      source_root: "notes",
      relative_path: `${id}.md`,
      title: id,
      content_hash: "hash",
      acknowledged_hash: "hash",
      status: "synced",
      mount_status: "mounted",
      excluded_by_blacklist: false,
      ingested_at: "2026-01-01T00:00:00Z",
      acknowledged_at: "2026-01-01T00:00:00Z",
      author_user_id: null,
    },
    content_markdown: content,
    wikilinks: [],
  };
}

/** 六篇无项目样本：复查（起点）+ 晚班 + 早班 + 再查 + 复验 + 音乐会（干扰但含短语）。 */
function sixDocContents(): ReadonlyArray<{ id: string; content: string }> {
  return [
    { id: "复查", content: "排练厅打印两张票，早晚班都查到任务重发，排除卡纸。" },
    { id: "晚班", content: "排练厅打印两张票，晚班也怀疑卡纸。" },
    { id: "早班", content: "早班记录：排练厅打印了两张票。" },
    { id: "再查", content: "再查确认排练厅打印两张票，只改了早班。" },
    { id: "复验", content: "复验：这次试了十次，每次一张，排练厅打印两张票成立。" },
    { id: "音乐会", content: "音乐会的预约要求里提到排练厅打印两张票是入场条件。" },
  ];
}

interface FakeDoc {
  readonly id: string;
  readonly content: string;
  readonly startLine: number;
  readonly endLine: number;
}

/** 内存 FTS 桶：命中所有含检索词前缀子串的文档段（真实内核完成打分排序）。 */
function makeFakeEngine(docs: readonly FakeDoc[]) {
  const hitsFor = (expr: string): PassageFtsHitRow[] => {
    const probe = expr.replace(/["*]/g, "").replace(/\s+/g, "").slice(0, 3);
    return docs
      .filter((doc) => doc.content.includes(probe))
      .map(
        (doc): PassageFtsHitRow => ({
          passage_id: `p-${doc.id}`,
          document_id: doc.id,
          heading_path: [],
          passage_kind: "prose",
          block_id: null,
          start_line: doc.startLine,
          end_line: doc.endLine,
          char_count: doc.content.length,
          passage_hash: "ph",
          anchors: { tags: [], codes: [], versions: [], wikilinks: [], project_scope: null },
          event_date: null,
          ordinal: 0,
          bm25_rank: -1,
        }),
      );
  };
  return { iterateFts: hitsFor, getById: () => null };
}

/** 召回依赖：内存登记表（documentId → 片段行），全部默认可见。 */
function makeDeps(
  docs: readonly FakeDoc[],
  options?: {
    readonly projectByDoc?: ReadonlyMap<string, string | null>;
    readonly hiddenDocs?: ReadonlySet<string>;
    readonly unregistered?: ReadonlySet<string>;
    readonly outOfScopeDocs?: ReadonlySet<string>;
  },
): EvidenceRecallDeps {
  const documentsById = new Map<string, RuntimeDocument>(
    docs.map((doc) => [doc.id, makeDoc(doc.id, doc.content)]),
  );
  const projectOf = (id: string): string | null => options?.projectByDoc?.get(id) ?? null;
  return {
    documentsById,
    aliasGlossary: [],
    passagesEngine: makeFakeEngine(docs),
    loadRangeText: (documentId) => {
      const doc = docs.find((d) => d.id === documentId);
      return doc ? doc.content : "";
    },
    getProjectForDocument: projectOf,
    isVisible: (documentId) => !(options?.hiddenDocs?.has(documentId) ?? false),
    inAuthorizedScope: (documentId) => !(options?.outOfScopeDocs?.has(documentId) ?? false),
    findEvidenceRecord: (documentId, startLine, endLine) => {
      const key = `${documentId}#${startLine}-${endLine}`;
      if (options?.unregistered?.has(key)) return null;
      const doc = docs.find((d) => d.id === documentId);
      if (!doc) return null;
      return {
        evidence_id: `ev-${documentId}`,
        document_id: documentId,
        source_sequence: 1,
        content_hash: `hash-${documentId}`,
        start_line: startLine,
        end_line: endLine,
        range_hash: `range-${key}`,
        relative_path: `${documentId}.md`,
      };
    },
    getExistingGroupIds: () => new Map(),
  };
}

describe("domains/documents/evidence-recall（每起点独立输入）", () => {
  it("句切：按句号/全半角逗号/问叹号/换行切分，去空去重，限长限量", () => {
    expect(splitIntoSentences("排练厅打印两张票，晚班怀疑卡纸。卡纸?\n\n排练厅打印两张票")).toEqual(
      ["排练厅打印两张票", "晚班怀疑卡纸", "卡纸"],
    );
    expect(
      splitIntoSentences(`${"长".repeat(EVIDENCE_RECALL_PARAMS.maxSentenceChars + 1)}。短句`),
    ).toEqual(["短句"]);
  });

  it("六篇无项目样本：复查短句命中全部 6 篇（含自身），其余 5 篇全部召回", async () => {
    const docs = sixDocContents().map((entry) => ({
      id: entry.id,
      content: entry.content,
      startLine: 3,
      endLine: 4,
    }));
    const deps = makeDeps(docs);
    const inputs = await buildEvidenceStartInputs(deps, [
      { documentId: "复查", startLine: 3, endLine: 4 },
    ]);
    expect(inputs).toHaveLength(1);
    const input = inputs[0]!;
    const docsInUnits = new Set(input.units.map((unit) => unit.documentId));
    for (const doc of docs) {
      expect(docsInUnits.has(doc.id)).toBe(true);
    }
    // 自身（变更段）恒为首位，且每起点输入 ≤9 段。
    expect(input.units[0]!.documentId).toBe("复查");
    expect(input.units.length).toBeLessThanOrEqual(EVIDENCE_RECALL_PARAMS.unitsPerInput);
    // 全部候选映射到真实片段登记编号，且带身份五元组与送模文本。
    for (const unit of input.units) {
      expect(unit.evidenceId).toMatch(/^ev-/);
      expect(unit.sourceSequence).toBe(1);
      expect(unit.rangeHash.length).toBeGreaterThan(0);
      expect(unit.text.length).toBeGreaterThan(0);
    }
  });

  it("显式项目冲突剔除：无项目起点不引入显式项目命中，无项目命中保留", async () => {
    const docs: FakeDoc[] = [
      { id: "start", content: "排练厅打印两张票", startLine: 1, endLine: 1 },
      { id: "projB", content: "排练厅打印两张票B", startLine: 1, endLine: 1 },
      { id: "projC", content: "排练厅打印两张票C", startLine: 1, endLine: 1 },
      { id: "blank", content: "排练厅打印两张票无项目", startLine: 1, endLine: 1 },
    ];
    const deps = makeDeps(docs, {
      projectByDoc: new Map([
        ["start", null],
        ["projB", "项目B"],
        ["projC", "项目C"],
        ["blank", null],
      ]),
    });
    const inputs = await buildEvidenceStartInputs(deps, [
      { documentId: "start", startLine: 1, endLine: 1 },
    ]);
    const docsInUnits = new Set(inputs[0]!.units.map((unit) => unit.documentId));
    expect(docsInUnits.has("projB")).toBe(false);
    expect(docsInUnits.has("projC")).toBe(false);
    expect(docsInUnits.has("blank")).toBe(true);
    expect(docsInUnits.has("start")).toBe(true);
  });

  it("起点显式项目 A：不同项目命中剔除，同项目与无项目保留", async () => {
    const docs: FakeDoc[] = [
      { id: "startA", content: "排练厅打印两张票", startLine: 1, endLine: 1 },
      { id: "sameA", content: "排练厅打印两张票同项目", startLine: 1, endLine: 1 },
      { id: "otherB", content: "排练厅打印两张票异项目", startLine: 1, endLine: 1 },
      { id: "blank2", content: "排练厅打印两张票空项目", startLine: 1, endLine: 1 },
    ];
    const deps = makeDeps(docs, {
      projectByDoc: new Map([
        ["startA", "项目A"],
        ["sameA", "项目A"],
        ["otherB", "项目B"],
        ["blank2", null],
      ]),
    });
    const inputs = await buildEvidenceStartInputs(deps, [
      { documentId: "startA", startLine: 1, endLine: 1 },
    ]);
    const docsInUnits = new Set(inputs[0]!.units.map((unit) => unit.documentId));
    expect(docsInUnits.has("sameA")).toBe(true);
    expect(docsInUnits.has("blank2")).toBe(true);
    expect(docsInUnits.has("otherB")).toBe(false);
  });

  it("隐藏文档命中剔除；未登记为片段的命中丢弃（不伪造身份）；范围外成员不进载荷", async () => {
    const docs: FakeDoc[] = [
      { id: "start", content: "排练厅打印两张票", startLine: 1, endLine: 1 },
      { id: "hidden", content: "排练厅打印两张票隐藏", startLine: 1, endLine: 1 },
      { id: "unreg", content: "排练厅打印两张票未登记", startLine: 1, endLine: 1 },
      { id: "private", content: "排练厅打印两张票范围外", startLine: 1, endLine: 1 },
    ];
    const deps = makeDeps(docs, {
      hiddenDocs: new Set(["hidden"]),
      unregistered: new Set(["unreg#1-1"]),
      outOfScopeDocs: new Set(["private"]),
    });
    const inputs = await buildEvidenceStartInputs(deps, [
      { documentId: "start", startLine: 1, endLine: 1 },
    ]);
    const docsInUnits = new Set(inputs[0]!.units.map((unit) => unit.documentId));
    expect(docsInUnits.has("hidden")).toBe(false);
    expect(docsInUnits.has("unreg")).toBe(false);
    expect(docsInUnits.has("private")).toBe(false);
    expect(docsInUnits.has("start")).toBe(true);
  });

  it("起点本身范围外：整份输入作废（不入队不送模）", async () => {
    const docs: FakeDoc[] = [
      { id: "outside", content: "排练厅打印两张票", startLine: 1, endLine: 1 },
      { id: "inside", content: "排练厅打印两张票范围内", startLine: 1, endLine: 1 },
    ];
    const deps = makeDeps(docs, { outOfScopeDocs: new Set(["outside"]) });
    const inputs = await buildEvidenceStartInputs(deps, [
      { documentId: "outside", startLine: 1, endLine: 1 },
    ]);
    expect(inputs).toHaveLength(0);
  });

  it("每起点一份独立输入；跨起点相同输入集合只送一次（UI-R24-05 去重）", async () => {
    const docs: FakeDoc[] = Array.from({ length: 25 }, (_, i) => ({
      id: `doc${i}`,
      content: "排练厅打印两张票",
      startLine: 1,
      endLine: 1,
    }));
    const deps = makeDeps(docs);
    const starts = docs.map((doc) => ({ documentId: doc.id, startLine: 1, endLine: 1 }));
    const inputs = await buildEvidenceStartInputs(deps, starts);
    // 全同内容样本：起点 doc0/doc1/doc10..doc14 的候选集完全一致 → 合并为同一输入集合，
    // 其余起点各一份（去重后 19 份，重复 6 份不入队）；作业分组由执行器按项目分桶。
    expect(inputs).toHaveLength(19);
    const produced = new Set(inputs.map((input) => input.start.documentId));
    expect(produced.has("doc0")).toBe(true);
    expect(produced.has("doc1")).toBe(false);
    for (const input of inputs) {
      expect(input.units[0]!.documentId).toBe(input.start.documentId);
      expect(input.units.length).toBeLessThanOrEqual(EVIDENCE_RECALL_PARAMS.unitsPerInput);
    }
  });

  it("已有组可读成员随候选带回（existingGroupIds，仅程序内部比对）", async () => {
    const docs: FakeDoc[] = [
      { id: "start", content: "排练厅打印两张票", startLine: 1, endLine: 1 },
      { id: "member", content: "排练厅打印两张票同组", startLine: 1, endLine: 1 },
    ];
    const deps = makeDeps(docs);
    const withGroups: EvidenceRecallDeps = {
      ...deps,
      getExistingGroupIds: (evidenceIds) => {
        const map = new Map<string, string[]>();
        for (const id of evidenceIds) map.set(id, ["eg_existing"]);
        return map;
      },
    };
    const inputs = await buildEvidenceStartInputs(withGroups, [
      { documentId: "start", startLine: 1, endLine: 1 },
    ]);
    for (const unit of inputs[0]!.units) {
      expect(unit.existingGroupIds).toContain("eg_existing");
    }
    // 组 ID 不进模型消息：由 evidence-group-llm 的消息装配保证（另测）。
  });

  it("复核负例回归：起点短句不命中时，邻段短句的命中不产生输入（无跨篇绝不发送）", async () => {
    // 同文档两段：起点（第 3 段）句子无任何命中；邻段（第 4 段）句子可命中其他文档。
    // 旧实现借邻段短句跨篇检索并拉入其他文档 → 修复后整份输入作废（零送模）。
    const docs: FakeDoc[] = [
      { id: "startDoc", content: "复核机器的例行记录，无任何异常描述。", startLine: 3, endLine: 3 },
      { id: "startDoc", content: "印刷车间今天临时改用了新的纸张规格。", startLine: 4, endLine: 4 },
      { id: "otherDoc", content: "印刷车间纸张规格变更通知。", startLine: 1, endLine: 1 },
    ];
    // fake engine 只命中含「印刷车间」的材料（即邻段与其他文档），起点短句零命中。
    const deps = makeDeps(docs);
    const inputs = await buildEvidenceStartInputs(deps, [
      { documentId: "startDoc", startLine: 3, endLine: 3 },
    ]);
    // 邻段短句命中不得产生跨篇输入：起点自身零命中 → 绝不单独发送。
    expect(inputs).toHaveLength(0);
  });

  it("同篇其余片段命中不算跨篇：仅同篇命中时同样不发送", async () => {
    const docs: FakeDoc[] = [
      { id: "startDoc", content: "排练厅打印两张票", startLine: 1, endLine: 1 },
      { id: "startDoc", content: "排练厅打印两张票的同篇后续段落", startLine: 2, endLine: 2 },
    ];
    const deps = makeDeps(docs);
    const inputs = await buildEvidenceStartInputs(deps, [
      { documentId: "startDoc", startLine: 1, endLine: 1 },
    ]);
    expect(inputs).toHaveLength(0);
  });

  it("范围核对先于读取原文（fix3 sameVaultPrivacy）：范围外起点不回读、不误报", async () => {
    const docs: FakeDoc[] = [
      { id: "outside", content: "排练厅打印两张票", startLine: 1, endLine: 1 },
      { id: "inside", content: "排练厅打印两张票范围内", startLine: 1, endLine: 1 },
    ];
    const deps = makeDeps(docs, { outOfScopeDocs: new Set(["outside"]) });
    // 范围外资料一旦被回读即抛错（模拟改写后 SOURCE_CHANGED 误报路径）——
    // 修复后范围核对先行，绝不触发回读，整起点静默跳过。
    const guardedDeps: EvidenceRecallDeps = {
      ...deps,
      loadRangeText: (documentId) => {
        if (documentId === "outside") throw new Error("EVIDENCE_RECALL_SOURCE_CHANGED");
        return docs.find((d) => d.id === documentId)?.content ?? "";
      },
    };
    const inputs = await buildEvidenceStartInputs(guardedDeps, [
      { documentId: "outside", startLine: 1, endLine: 1 },
    ]);
    expect(inputs).toHaveLength(0);
  });

  it("前置谓词在检索截断前生效（fix3）：范围外海量命中不挤掉范围内唯一候选", async () => {
    // 300 条范围外同词材料排在前，范围内唯一候选排在最后（超出截断窗口）——
    // 旧实现先评分截断再过滤会把范围内候选挤掉；前置谓词必须保留它。
    const docs: FakeDoc[] = [
      { id: "start", content: "排练厅打印两张票", startLine: 1, endLine: 1 },
      ...Array.from({ length: 300 }, (_, i) => ({
        id: `noise${i}`,
        content: "排练厅打印两张票噪声",
        startLine: 1,
        endLine: 1,
      })),
      { id: "target", content: "排练厅打印两张票范围内", startLine: 1, endLine: 1 },
    ];
    const deps = makeDeps(docs, {
      outOfScopeDocs: new Set(docs.filter((d) => d.id.startsWith("noise")).map((d) => d.id)),
    });
    const inputs = await buildEvidenceStartInputs(deps, [
      { documentId: "start", startLine: 1, endLine: 1 },
    ]);
    expect(inputs).toHaveLength(1);
    expect(
      inputs[0]!.units.some((unit) => unit.documentId === "target"),
      "范围内候选必须在截断前保留",
    ).toBe(true);
  });
});
