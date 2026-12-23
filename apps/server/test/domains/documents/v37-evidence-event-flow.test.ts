import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { createEvidenceGroupStore } from "../../../src/core/collab-evidence-group-ops.js";
import { createEvidenceWriter } from "../../../src/core/collab-evidence-ops.js";
import { CollabSqliteEngine } from "../../../src/core/collab-sqlite-ops.js";
import { analyzeEvidenceInput } from "../../../src/domains/documents/evidence-analyze.js";
import { computeEvidenceGroupPromptVer } from "../../../src/domains/documents/evidence-group-llm.js";
import type {
  EvidenceCandidateUnit,
  EvidenceStartInput,
} from "../../../src/domains/documents/evidence-recall.js";

/**
 * v3.7 W4 F3 事件候选编排集成回归（UI-R24-03 / AC-R24-03 / AC-R24-04 / ADR-120）：
 * - 组完成（四条齐备）时随组同事务落事件候选：source = 本次变更起点（E1），
 *   target = 模型目标解析出的本组成员；状态由程序状态机按观察事实落定；
 * - 同组更新（同成员快照）：补充更新原组不另开组，只按对去重补事件并记新水位；
 * - 同一对（来源+类型+目标）重复提案落 rejected 行可追溯，存活事件只记一次；
 * - 复验（retested）不倒推：新复验事件绝不改写既有事件状态；
 * - 模型 topic/rationale 不落库；事件 rationale 恒空串。
 * 全部夹具跑 `os.tmpdir()`，模型用替身，绝不真实出网。
 */

const engines: CollabSqliteEngine[] = [];
const tmpDirs: string[] = [];

afterEach(() => {
  for (const engine of engines.splice(0)) engine.close();
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const LIB = "lib-flow";

interface SeededRecord {
  readonly evidenceId: string;
  readonly sequence: number;
}

/** 预置一条片段（可指定初始批与全文哈希），返回真实 evidence_id 与观察序号。 */
function seedRecord(
  engine: CollabSqliteEngine,
  documentId: string,
  options: { readonly initialBatch?: boolean; readonly contentHash?: string } = {},
): SeededRecord {
  const contentHash = options.contentHash ?? `hash-${documentId}`;
  const writer = createEvidenceWriter({ collab: engine, libraryId: LIB });
  const { sourceSequence } = writer.recordObservation({
    documentId,
    relativePath: `notes/${documentId}.md`,
    contentHash,
    batchId: options.initialBatch === false ? `scan-${documentId}` : "initial",
    initialBatch: options.initialBatch !== false,
    fragments: [
      {
        documentId,
        contentHash,
        startLine: 2,
        endLine: 3,
        rangeHash: `range-${documentId}`,
        excerptSha256: `sha-${documentId}`,
      },
    ],
    observedAt: "2026-12-22T00:00:00.000Z",
  });
  const row = engine.db
    .prepare(
      "SELECT evidence_id FROM evidence_records WHERE library_id = ? AND document_id = ? AND source_sequence = ?",
    )
    .get(LIB, documentId, sourceSequence) as { evidence_id: string };
  return { evidenceId: row.evidence_id, sequence: sourceSequence };
}

const DOC_NAMES = ["晚班", "复查", "复验"] as const;

function makeUnits(
  records: readonly SeededRecord[],
  docNames: readonly string[] = DOC_NAMES,
): EvidenceCandidateUnit[] {
  return records.map((record, index) => ({
    evidenceId: record.evidenceId,
    documentId: docNames[index]!,
    sourceSequence: record.sequence,
    contentHash: `hash-${docNames[index]}`,
    startLine: 2,
    endLine: 3,
    rangeHash: `range-${docNames[index]}`,
    projectScope: null,
    text: `候选材料 ${index} 的原文文本。`,
    existingGroupIds: [],
  }));
}

function makeInput(units: readonly EvidenceCandidateUnit[]): EvidenceStartInput {
  return {
    start: { documentId: units[0]!.documentId, startLine: 2, endLine: 3 },
    startProject: null,
    units,
  };
}

const OK_SLOT = { base_url: "http://127.0.0.1:9/v1", model: "stub" };
const OK_GUARD = { action: "allow_plain" as const, text: "", hit_summary: "" };

/** wire 协议替身：单组提案（exclude 自动补齐未分组编号）。 */
function llmReturning(
  groups: Array<{ members: number[]; target: number; eventType: string }>,
  totalUnits = 3,
) {
  const grouped = new Set(groups.flatMap((group) => group.members));
  const autoExclude = Array.from({ length: totalUnits }, (_, i) => i).filter(
    (i) => !grouped.has(i),
  );
  return async () => ({
    content: JSON.stringify({
      groups: groups.map((group, gi) => ({
        exclude: (group.members.length === totalUnits ? [] : autoExclude).map((m) => `E${m + 1}`),
        members: group.members.map((m) => `E${m + 1}`),
        topic: `主题${gi}`,
        event_type: group.eventType,
        target_ref: `E${group.target + 1}`,
        rationale: "同一实践过程的记录链",
      })),
    }),
    finish_reason: "stop",
  });
}

function makeDeps(
  engine: CollabSqliteEngine,
  overrides?: {
    readonly modelFingerprint?: string;
    readonly callLlm?: ReturnType<typeof llmReturning>;
  },
) {
  return {
    groupStore: createEvidenceGroupStore({ collab: engine, libraryId: LIB }),
    slot: OK_SLOT,
    apiKey: "stub-key",
    modelFingerprint: overrides?.modelFingerprint ?? "fp-1",
    promptVer: computeEvidenceGroupPromptVer(),
    callLlm:
      overrides?.callLlm ?? llmReturning([{ members: [0, 1], target: 1, eventType: "corrected" }]),
    recheckBeforeSend: () => {},
    recheckBeforePersist: () => {},
    verifyMemberRange: () => true,
    isVisible: () => true,
    guardText: () => OK_GUARD,
  };
}

function listGroupRows(engine: CollabSqliteEngine): Array<{ group_id: string }> {
  return engine.db
    .prepare("SELECT group_id FROM evidence_groups WHERE library_id = ? ORDER BY rowid")
    .all(LIB) as Array<{ group_id: string }>;
}

interface EventRow {
  readonly event_id: string;
  readonly group_id: string;
  readonly event_type: string;
  readonly status: string;
  readonly status_reason: string;
  readonly source_evidence_id: string;
  readonly source_sequence: number;
  readonly target_evidence_id: string | null;
  readonly target_sequence: number | null;
  readonly depends_on_event_id: string | null;
  readonly rationale: string;
}

function listEvents(engine: CollabSqliteEngine): EventRow[] {
  return engine.db
    .prepare(
      `SELECT e.event_id, e.group_id, e.event_type, e.status, e.status_reason,
              e.source_evidence_id, e.source_sequence, e.target_evidence_id, e.target_sequence,
              e.depends_on_event_id, e.rationale
       FROM evidence_events e WHERE e.library_id = ? ORDER BY e.rowid`,
    )
    .all(LIB) as EventRow[];
}

describe("domains/documents/evidence-event-flow（事件候选编排）", () => {
  it("组完成随组落事件候选：端点为成员与真实序号；批内无日期 → 待核对；模型文本不落库", async () => {
    const vault = createTempVault("cheeses-evidence-event-flow-");
    tmpDirs.push(vault.dir);
    const engine = CollabSqliteEngine.open(vault.realDir);
    engines.push(engine);
    const records = DOC_NAMES.map((doc) => seedRecord(engine, doc));
    const input = makeInput(makeUnits(records));

    const outcome = await analyzeEvidenceInput(input, makeDeps(engine));
    expect(outcome.status).toBe("done");
    if (outcome.status !== "done") throw new Error("unreachable: outcome must be done");
    expect(outcome.groupIds).toHaveLength(1);

    const groups = listGroupRows(engine);
    expect(groups).toHaveLength(1);
    // 事件端点解析：source = E1（变更起点），target = E2（模型目标）
    const events = listEvents(engine);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      group_id: groups[0]!.group_id,
      event_type: "corrected",
      status: "needs_review",
      status_reason: "EVIDENCE_EVENT_ORDER_MISSING",
      source_evidence_id: records[0]!.evidenceId,
      source_sequence: records[0]!.sequence,
      target_evidence_id: records[1]!.evidenceId,
      target_sequence: records[1]!.sequence,
      depends_on_event_id: null,
      rationale: "",
    });
    // 组主题/理由为固定安全文字，模型自由文本零落库
    const group = engine.db
      .prepare("SELECT topic, rationale FROM evidence_groups WHERE group_id = ?")
      .get(groups[0]!.group_id) as { topic: string; rationale: string };
    expect(group.topic).not.toContain("主题0");
    expect(group.rationale).not.toContain("记录链");
  });

  it("后续观察序号可比：来源晚于目标 → structurally_valid（只表可追溯）", async () => {
    const vault = createTempVault("cheeses-evidence-event-flow-2-");
    tmpDirs.push(vault.dir);
    const engine = CollabSqliteEngine.open(vault.realDir);
    engines.push(engine);
    // 两个文档各自后续观察（非初始批）：复查 seq 1、晚班 seq 2（晚班为变更起点且更晚）
    const target = seedRecord(engine, "复查", { initialBatch: false });
    const start = seedRecord(engine, "晚班", { initialBatch: false });
    const input = makeInput([
      {
        evidenceId: start.evidenceId,
        documentId: "晚班",
        sourceSequence: start.sequence,
        contentHash: "hash-晚班",
        startLine: 2,
        endLine: 3,
        rangeHash: "range-晚班",
        projectScope: null,
        text: "起点的原文文本。",
        existingGroupIds: [],
      },
      {
        evidenceId: target.evidenceId,
        documentId: "复查",
        sourceSequence: target.sequence,
        contentHash: "hash-复查",
        startLine: 2,
        endLine: 3,
        rangeHash: "range-复查",
        projectScope: null,
        text: "目标的原文文本。",
        existingGroupIds: [],
      },
    ]);
    const outcome = await analyzeEvidenceInput(input, {
      ...makeDeps(engine, {
        callLlm: llmReturning([{ members: [0, 1], target: 1, eventType: "corrected" }], 2),
      }),
    });
    expect(outcome.status).toBe("done");
    expect(listEvents(engine)[0]).toMatchObject({
      event_type: "corrected",
      status: "structurally_valid",
      status_reason: "EVIDENCE_EVENT_ORDER_BY_SEQUENCE",
      source_sequence: start.sequence,
      target_sequence: target.sequence,
    });
  });

  it("同组更新不另开组：复验只补事件不倒推既有状态；同一对重复提案落 rejected 可追溯", async () => {
    const vault = createTempVault("cheeses-evidence-event-flow-3-");
    tmpDirs.push(vault.dir);
    const engine = CollabSqliteEngine.open(vault.realDir);
    engines.push(engine);
    const records = DOC_NAMES.map((doc) => seedRecord(engine, doc));
    const input = makeInput(makeUnits(records));

    // 第一轮：更正（批内无日期 → 待核对）
    await analyzeEvidenceInput(
      input,
      makeDeps(engine, {
        callLlm: llmReturning([{ members: [0, 1], target: 1, eventType: "corrected" }]),
      }),
    );
    const groupsAfterFirst = listGroupRows(engine);
    expect(groupsAfterFirst).toHaveLength(1);
    const originalEvent = listEvents(engine)[0]!;
    expect(originalEvent.status).toBe("needs_review");

    // 第二轮（换模型 → 新输出版本）：同成员快照、复验类型 → 同组更新，不另开组
    await analyzeEvidenceInput(
      input,
      makeDeps(engine, {
        modelFingerprint: "fp-2",
        callLlm: llmReturning([{ members: [0, 1], target: 1, eventType: "retested" }]),
      }),
    );
    expect(listGroupRows(engine)).toEqual(groupsAfterFirst);
    const afterRetest = listEvents(engine);
    expect(afterRetest).toHaveLength(2);
    expect(afterRetest[0]).toEqual(originalEvent); // 复验不倒推：既有更正事件零改写
    expect(afterRetest[1]).toMatchObject({
      group_id: originalEvent.group_id,
      event_type: "retested",
      status: "needs_review",
      status_reason: "EVIDENCE_EVENT_ORDER_MISSING",
    });

    // 第三轮（再换模型）：同一对（来源+类型+目标）重复提案 → rejected 行引用原事件
    await analyzeEvidenceInput(
      input,
      makeDeps(engine, {
        modelFingerprint: "fp-3",
        callLlm: llmReturning([{ members: [0, 1], target: 1, eventType: "corrected" }]),
      }),
    );
    const afterDuplicate = listEvents(engine);
    expect(afterDuplicate).toHaveLength(3);
    expect(afterDuplicate[2]).toMatchObject({
      group_id: originalEvent.group_id,
      event_type: "corrected",
      status: "rejected",
      status_reason: `EVIDENCE_EVENT_DUPLICATE:${originalEvent.event_id}`,
    });
    const liveCorrected = engine.db
      .prepare(
        "SELECT COUNT(*) AS c FROM evidence_events WHERE event_type = 'corrected' AND status <> 'rejected'",
      )
      .get() as { c: number };
    expect(liveCorrected.c).toBe(1);
    // 每轮输出版本独立记水位（同组更新也记完成）
    const watermarks = engine.db
      .prepare("SELECT COUNT(*) AS c FROM evidence_watermarks WHERE library_id = ?")
      .get(LIB) as { c: number };
    expect(watermarks.c).toBe(3);
  });

  it("同组更新与建组同口径：不含变更起点的既有组复算只记水位零事件，重试零抛错", async () => {
    const vault = createTempVault("cheeses-evidence-event-flow-4-");
    tmpDirs.push(vault.dir);
    const engine = CollabSqliteEngine.open(vault.realDir);
    engines.push(engine);
    // 四份输入：模型合法提案两个组——{E2,E3}（不含起点 E1）与 {E1,E4}（含起点）
    const fourDocs = ["晚班", "复查", "复验", "再查"];
    const records = fourDocs.map((doc) => seedRecord(engine, doc));
    const input = makeInput(makeUnits(records, fourDocs));
    const twoGroups = (eventTypeNoAnchor: string, eventTypeAnchor: string) =>
      llmReturning(
        [
          { members: [1, 2], target: 2, eventType: eventTypeNoAnchor },
          { members: [0, 3], target: 3, eventType: eventTypeAnchor },
        ],
        4,
      );

    // 首轮：两组落库；{E2,E3} 不含起点 → 建组路径本就不带事件种子
    await analyzeEvidenceInput(
      input,
      makeDeps(engine, { callLlm: twoGroups("supplemented", "observed") }),
    );
    const groupsAfterFirst = listGroupRows(engine);
    expect(groupsAfterFirst).toHaveLength(2);
    const eventsAfterFirst = listEvents(engine);
    expect(eventsAfterFirst).toHaveLength(1);
    expect(eventsAfterFirst[0]).toMatchObject({
      event_type: "observed",
      status: "structurally_valid",
      source_evidence_id: records[0]!.evidenceId,
    });
    const groupWithoutAnchor = groupsAfterFirst.find(
      (group) => group.group_id !== eventsAfterFirst[0]!.group_id,
    )!;
    const noAnchorEvents = () =>
      listEvents(engine).filter((event) => event.group_id === groupWithoutAnchor.group_id);

    // 次轮（换模型复算，快照命中既有组走 updates）：不含起点的组不得因越组 source 抛错
    await analyzeEvidenceInput(
      input,
      makeDeps(engine, {
        modelFingerprint: "fp-2",
        callLlm: twoGroups("supplemented", "retested"),
      }),
    );
    expect(listGroupRows(engine)).toEqual(groupsAfterFirst);
    expect(noAnchorEvents()).toHaveLength(0); // 零事件（只记完成水位）
    expect(listEvents(engine)).toHaveLength(2); // 含起点的组补入复验事件

    // 同版本重试：水位命中 already_completed，不抛错
    const retry = await analyzeEvidenceInput(
      input,
      makeDeps(engine, {
        modelFingerprint: "fp-2",
        callLlm: twoGroups("supplemented", "retested"),
      }),
    );
    expect(retry.status).toBe("already_completed");

    // 再换模型第三次复算：同样零抛错，不含起点的组依旧零事件
    await analyzeEvidenceInput(
      input,
      makeDeps(engine, {
        modelFingerprint: "fp-3",
        callLlm: twoGroups("supplemented", "retested"),
      }),
    );
    expect(listGroupRows(engine)).toEqual(groupsAfterFirst);
    expect(noAnchorEvents()).toHaveLength(0);
    // 三轮输出版本各自记水位（次轮同版本重试命中已 completed 不再记）
    const watermarks = engine.db
      .prepare("SELECT COUNT(*) AS c FROM evidence_watermarks WHERE library_id = ?")
      .get(LIB) as { c: number };
    expect(watermarks.c).toBe(3);
  });

  it("混合轮（新建组+同组更新）整轮单事务：水位只写一次、更新事件不丢、重试零遗漏", async () => {
    const vault = createTempVault("cheeses-evidence-event-flow-5-");
    tmpDirs.push(vault.dir);
    const engine = CollabSqliteEngine.open(vault.realDir);
    engines.push(engine);
    const fourDocs = ["晚班", "复查", "复验", "再查"];
    const records = fourDocs.map((doc) => seedRecord(engine, doc));
    const input = makeInput(makeUnits(records, fourDocs));

    // 首轮：单组 {E1,E2} 更正事件落库
    await analyzeEvidenceInput(
      input,
      makeDeps(engine, {
        callLlm: llmReturning([{ members: [0, 1], target: 1, eventType: "corrected" }], 4),
      }),
    );
    const groupsAfterFirst = listGroupRows(engine);
    expect(groupsAfterFirst).toHaveLength(1);
    const anchorGroup = groupsAfterFirst[0]!.group_id;
    expect(listEvents(engine)).toHaveLength(1);

    // 次轮混合响应：{E1,E2} 快照命中既有组（同组更新，补复验事件）+ {E3,E4} 新建组
    await analyzeEvidenceInput(
      input,
      makeDeps(engine, {
        modelFingerprint: "fp-2",
        callLlm: llmReturning(
          [
            { members: [0, 1], target: 1, eventType: "retested" },
            { members: [2, 3], target: 3, eventType: "supplemented" },
          ],
          4,
        ),
      }),
    );
    const groupsAfterMixed = listGroupRows(engine);
    expect(groupsAfterMixed).toHaveLength(2);
    // 关键回归：同组更新的复验事件必须真实落库（此前被先写的水位静默吞掉）
    const anchorEvents = listEvents(engine).filter((event) => event.group_id === anchorGroup);
    expect(anchorEvents).toHaveLength(2);
    expect(anchorEvents[0]).toMatchObject({ event_type: "corrected", status: "needs_review" });
    expect(anchorEvents[1]).toMatchObject({
      event_type: "retested",
      status: "needs_review",
      status_reason: "EVIDENCE_EVENT_ORDER_MISSING",
    });
    // 新建组完整落库（analyzed 指纹齐备）
    const freshGroup = engine.db
      .prepare(
        "SELECT analysis_status, model_id, input_set_hash FROM evidence_groups WHERE group_id <> ?",
      )
      .get(anchorGroup) as { analysis_status: string; model_id: string; input_set_hash: string };
    expect(freshGroup.analysis_status).toBe("analyzed");
    expect(freshGroup.model_id).toBe("fp-2");
    expect(freshGroup.input_set_hash).not.toBe("");
    // 整轮水位只写一次：两轮共两条
    const watermarks = engine.db
      .prepare("SELECT COUNT(*) AS c FROM evidence_watermarks WHERE library_id = ?")
      .get(LIB) as { c: number };
    expect(watermarks.c).toBe(2);

    // 同版本重试：already_completed，零遗漏（组、事件、水位零变化）
    const retry = await analyzeEvidenceInput(
      input,
      makeDeps(engine, {
        modelFingerprint: "fp-2",
        callLlm: llmReturning(
          [
            { members: [0, 1], target: 1, eventType: "retested" },
            { members: [2, 3], target: 3, eventType: "supplemented" },
          ],
          4,
        ),
      }),
    );
    expect(retry.status).toBe("already_completed");
    expect(listGroupRows(engine)).toEqual(groupsAfterMixed);
    expect(listEvents(engine).filter((event) => event.group_id === anchorGroup)).toHaveLength(2);
    const watermarksAfterRetry = engine.db
      .prepare("SELECT COUNT(*) AS c FROM evidence_watermarks WHERE library_id = ?")
      .get(LIB) as { c: number };
    expect(watermarksAfterRetry.c).toBe(2);
  });
});
