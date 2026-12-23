import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { invalidateEventsForChangedDocumentInTx } from "../../src/core/collab-evidence-event-invalidate.js";
import type { EvidenceEventDateResolver } from "../../src/core/collab-evidence-event-ops.js";
import {
  type EvidenceEventCandidateSeed,
  insertGroupEventCandidatesInTx,
} from "../../src/core/collab-evidence-event-ops.js";
import { createEvidenceWriter, maskedExcludedPath } from "../../src/core/collab-evidence-ops.js";
import { sanitizeExcludedDocumentInTx } from "../../src/core/collab-evidence-sanitize.js";
import { CollabSqliteEngine } from "../../src/core/collab-sqlite-ops.js";

/**
 * v3.7 W4 F3 事件候选写入层与失效降级引擎回归（UI-R24-03 / AC-R24-03 / AC-R24-04）：
 * - 落库：端点解析为本组成员 evidence_id + source_sequence；状态由程序状态机落定；
 *   rationale 恒空串（模型文本不落库）；depends_on 只接唯一可追溯先前一对；
 * - 去重：同一来源+类型+目标既有存活事件或本批重复 → 落 rejected 行可追溯，存活只一次；
 * - 失效：新观察/排除后直接相关事件 stale 并按 depends_on 级联下游（A 失效只撤相关、
 *   C 失效撤参与事件与依赖下游），独立部分保留并按当前事实重验；组存活成员不足两成员
 *   整组降级（排除清空组内容，新观察保留主题只置 stale）；终态幂等不重写；
 * - 排除清理沿用 sanitizeExcludedDocumentInTx 全链路（水位精确删除、原文清除）。
 * 全部夹具跑 `os.tmpdir()`。
 */

const engines: CollabSqliteEngine[] = [];
const tmpDirs: string[] = [];

afterEach(() => {
  for (const engine of engines.splice(0)) engine.close();
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeEngine(): CollabSqliteEngine {
  const vault = createTempVault("cheeses-evidence-events-");
  tmpDirs.push(vault.dir);
  const engine = CollabSqliteEngine.open(vault.realDir);
  engines.push(engine);
  return engine;
}

interface SeededRecord {
  readonly evidenceId: string;
  readonly sequence: number;
}

/** 预置一条片段（与观察行 FK 对齐），返回真实 evidence_id 与观察序号。 */
function seedRecord(
  engine: CollabSqliteEngine,
  libraryId: string,
  documentId: string,
  options: {
    readonly initialBatch?: boolean;
    readonly contentHash?: string;
    /** 采集批次标识（非初始批可指定；同批成员须同 batch_id 才能复现「同批不判先后」）。 */
    readonly batchId?: string;
  } = {},
): SeededRecord {
  const contentHash = options.contentHash ?? `hash-${documentId}`;
  const initialBatch = options.initialBatch !== false;
  const batchId = options.batchId ?? (initialBatch ? "initial" : "scan-x");
  const writer = createEvidenceWriter({ collab: engine, libraryId });
  const { sourceSequence } = writer.recordObservation({
    documentId,
    relativePath: `notes/${documentId}.md`,
    contentHash,
    batchId,
    initialBatch,
    fragments: [
      {
        documentId,
        contentHash,
        startLine: 2,
        endLine: 3,
        rangeHash: `range-${documentId}-${sourceSequenceGuard(contentHash)}`,
        excerptSha256: `sha-${documentId}`,
      },
    ],
    observedAt: "2026-12-22T00:00:00.000Z",
  });
  const row = engine.db
    .prepare(
      "SELECT evidence_id FROM evidence_records WHERE library_id = ? AND document_id = ? AND source_sequence = ?",
    )
    .get(libraryId, documentId, sourceSequence) as { evidence_id: string };
  return { evidenceId: row.evidence_id, sequence: sourceSequence };
}

function sourceSequenceGuard(contentHash: string): string {
  return contentHash.slice(-6);
}

/** 预置候选组（needs_review / analyzed 指纹齐备）+ 成员行。 */
function seedGroup(
  engine: CollabSqliteEngine,
  libraryId: string,
  groupId: string,
  memberIds: readonly string[],
): void {
  engine.db
    .prepare(
      `INSERT INTO evidence_groups (
         group_id, library_id, topic, target_ref, rationale, status, status_reason,
         analysis_status, analysis_reason, model_id, prompt_ver, input_set_hash, output_ver,
         created_at, updated_at
       ) VALUES (?, ?, '主题', ?, '', 'needs_review', '', 'analyzed', '', 'fp-1', 'pv-1', 'set-hash', 'out-ver', ?, ?)`,
    )
    .run(
      groupId,
      libraryId,
      memberIds[0] ?? "",
      "2026-12-22T00:00:00.000Z",
      "2026-12-22T00:00:00.000Z",
    );
  for (const evidenceId of memberIds) {
    engine.db
      .prepare(
        "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES (?, ?, ?)",
      )
      .run(groupId, libraryId, evidenceId);
  }
}

function seedWatermark(
  engine: CollabSqliteEngine,
  libraryId: string,
  groupId: string,
  inputSetHash: string,
): void {
  engine.db
    .prepare("UPDATE evidence_groups SET input_set_hash = ? WHERE library_id = ? AND group_id = ?")
    .run(inputSetHash, libraryId, groupId);
  engine.db
    .prepare(
      "INSERT INTO evidence_watermarks (library_id, input_set_hash, output_ver, completed_at) VALUES (?, ?, 'v1', ?)",
    )
    .run(libraryId, inputSetHash, "2026-12-22T00:00:00.000Z");
}

interface EventRow {
  readonly event_id: string;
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

function listEvents(engine: CollabSqliteEngine, groupId: string): EventRow[] {
  return engine.db
    .prepare(
      `SELECT event_id, event_type, status, status_reason, source_evidence_id, source_sequence,
              target_evidence_id, target_sequence, depends_on_event_id, rationale
       FROM evidence_events WHERE group_id = ? ORDER BY rowid`,
    )
    .all(groupId) as EventRow[];
}

function runInTx(
  engine: CollabSqliteEngine,
  libraryId: string,
  seeds: readonly EvidenceEventCandidateSeed[],
  resolveEventDate?: EvidenceEventDateResolver,
) {
  const tx = engine.db.transaction(() =>
    insertGroupEventCandidatesInTx(engine, libraryId, seeds, "2026-12-22T01:00:00.000Z", {
      resolveEventDate,
    }),
  );
  return tx();
}

/** 按文档固定正文日期的解析器（缺日期文档返回 null）。 */
function dateResolver(dates: Readonly<Record<string, string>>): EvidenceEventDateResolver {
  return (documentId) => dates[documentId] ?? null;
}

describe("core/collab-evidence-event-ops（事件候选写入）", () => {
  it("端点解析为成员 evidence_id+序号；状态由状态机落定；rationale 恒空；依赖接唯一先前一对", () => {
    const engine = makeEngine();
    const a = seedRecord(engine, "lib-a", "d1"); // seq 1
    const b = seedRecord(engine, "lib-a", "d2"); // seq 2
    const c = seedRecord(engine, "lib-a", "d3"); // seq 3
    const d = seedRecord(engine, "lib-a", "d4"); // seq 4
    seedGroup(engine, "lib-a", "g1", [a.evidenceId, b.evidenceId, c.evidenceId, d.evidenceId]);
    const resolveDate = dateResolver({
      d1: "2026-01-01",
      d2: "2026-02-01",
      d3: "2026-03-01",
      d4: "2026-04-01",
    });
    const summary = runInTx(
      engine,
      "lib-a",
      [
        {
          groupId: "g1",
          eventType: "observed",
          sourceEvidenceId: a.evidenceId,
          targetEvidenceId: null,
        },
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: b.evidenceId,
          targetEvidenceId: a.evidenceId,
        },
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: c.evidenceId,
          targetEvidenceId: a.evidenceId,
        },
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: d.evidenceId,
          targetEvidenceId: c.evidenceId,
        },
      ],
      resolveDate,
    );
    expect(summary.insertedCount).toBe(4);
    expect(summary.rejectedCount).toBe(0);
    const events = listEvents(engine, "g1");
    expect(events).toHaveLength(4);
    const [observed, bCorrectsA, cCorrectsA, dCorrectsC] = events;
    expect(observed).toMatchObject({
      event_type: "observed",
      status: "structurally_valid",
      status_reason: "EVIDENCE_EVENT_BASELINE_OBSERVED",
      source_evidence_id: a.evidenceId,
      source_sequence: a.sequence,
      target_evidence_id: null,
      target_sequence: null,
      rationale: "",
    });
    // 批内正文日期能分先后：b（02-01）晚于 a（01-01）→ 可追溯
    expect(bCorrectsA).toMatchObject({
      event_type: "corrected",
      status: "structurally_valid",
      status_reason: "EVIDENCE_EVENT_ORDER_BY_DATE",
      source_evidence_id: b.evidenceId,
      source_sequence: b.sequence,
      target_evidence_id: a.evidenceId,
      target_sequence: a.sequence,
    });
    expect(cCorrectsA).toMatchObject({
      status: "structurally_valid",
      status_reason: "EVIDENCE_EVENT_ORDER_BY_DATE",
    });
    // 目标可具体到先前一对：d 修正 c；以 c 为源的「先前一对」恰一条（c→a）→ 自动接依赖
    expect(dCorrectsC).toMatchObject({
      status: "structurally_valid",
      status_reason: "EVIDENCE_EVENT_ORDER_BY_DATE",
      target_evidence_id: c.evidenceId,
      depends_on_event_id: cCorrectsA!.event_id,
    });
    // observed 基线不是「一对」，不得充当依赖
    expect(bCorrectsA!.depends_on_event_id).toBeNull();
  });

  it("重复候选落 rejected 行可追溯（既有存活 + 本批重复），存活事件只记一次", () => {
    const engine = makeEngine();
    const a = seedRecord(engine, "lib-a", "d1");
    const b = seedRecord(engine, "lib-a", "d2");
    seedGroup(engine, "lib-a", "g1", [a.evidenceId, b.evidenceId]);
    const resolveDate = dateResolver({ d1: "2026-01-01", d2: "2026-02-01" });
    runInTx(
      engine,
      "lib-a",
      [
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: b.evidenceId,
          targetEvidenceId: a.evidenceId,
        },
      ],
      resolveDate,
    );
    const first = listEvents(engine, "g1")[0]!;
    expect(first.status).toBe("structurally_valid");

    // 同对跨批次重提 → rejected 行引用既有存活事件
    runInTx(
      engine,
      "lib-a",
      [
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: b.evidenceId,
          targetEvidenceId: a.evidenceId,
        },
      ],
      resolveDate,
    );
    const rows = listEvents(engine, "g1");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      status: "rejected",
      status_reason: `EVIDENCE_EVENT_DUPLICATE:${first.event_id}`,
    });
    const liveRows = engine.db
      .prepare(
        "SELECT COUNT(*) AS c FROM evidence_events WHERE group_id = 'g1' AND status <> 'rejected'",
      )
      .get() as { c: number };
    expect(liveRows.c).toBe(1);

    // 本批内重复同样只记一次存活 + 一行 rejected
    const fresh = makeEngine();
    const x = seedRecord(fresh, "lib-b", "x1");
    const y = seedRecord(fresh, "lib-b", "x2");
    seedGroup(fresh, "lib-b", "g1", [x.evidenceId, y.evidenceId]);
    const batchSummary = runInTx(fresh, "lib-b", [
      {
        groupId: "g1",
        eventType: "observed",
        sourceEvidenceId: x.evidenceId,
        targetEvidenceId: null,
      },
      {
        groupId: "g1",
        eventType: "observed",
        sourceEvidenceId: x.evidenceId,
        targetEvidenceId: null,
      },
    ]);
    expect(batchSummary).toEqual({ insertedCount: 1, rejectedCount: 1 });
    const batchRows = listEvents(fresh, "g1");
    expect(batchRows[1]!.status_reason).toBe(`EVIDENCE_EVENT_DUPLICATE:${batchRows[0]!.event_id}`);
  });

  it("跨组重复同对落 rejected 引用行：库级「同一来源、类型、目标只记一次」", () => {
    const engine = makeEngine();
    const a = seedRecord(engine, "lib-a", "d1");
    const b = seedRecord(engine, "lib-a", "d2");
    const c = seedRecord(engine, "lib-a", "d3");
    seedGroup(engine, "lib-a", "g1", [a.evidenceId, b.evidenceId]);
    seedGroup(engine, "lib-a", "g2", [a.evidenceId, b.evidenceId, c.evidenceId]);
    const dates = { d1: "2026-01-01", d2: "2026-02-01", d3: "2026-03-01" };
    // g1 先落 corrected b→a 与 observed b（均存活）
    runInTx(
      engine,
      "lib-a",
      [
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: b.evidenceId,
          targetEvidenceId: a.evidenceId,
        },
        {
          groupId: "g1",
          eventType: "observed",
          sourceEvidenceId: b.evidenceId,
          targetEvidenceId: null,
        },
      ],
      dateResolver(dates),
    );
    const g1Events = listEvents(engine, "g1");
    expect(g1Events.map((row) => row.status)).toEqual(["structurally_valid", "structurally_valid"]);

    // g2（不同快照）再提同对 corrected b→a 与 observed b → 库级判重落 rejected 引用行
    const summary = runInTx(
      engine,
      "lib-a",
      [
        {
          groupId: "g2",
          eventType: "corrected",
          sourceEvidenceId: b.evidenceId,
          targetEvidenceId: a.evidenceId,
        },
        {
          groupId: "g2",
          eventType: "observed",
          sourceEvidenceId: b.evidenceId,
          targetEvidenceId: null,
        },
        {
          groupId: "g2",
          eventType: "corrected",
          sourceEvidenceId: c.evidenceId,
          targetEvidenceId: a.evidenceId,
        },
      ],
      dateResolver(dates),
    );
    expect(summary).toEqual({ insertedCount: 1, rejectedCount: 2 });
    const g2Events = listEvents(engine, "g2");
    // listEvents 已按 group_id 过滤，行必然落 g2
    expect(g2Events[0]).toMatchObject({
      status: "rejected",
      status_reason: `EVIDENCE_EVENT_DUPLICATE:${g1Events[0]!.event_id}`,
      source_evidence_id: b.evidenceId,
      target_evidence_id: a.evidenceId,
    });
    expect(g2Events[1]).toMatchObject({
      status: "rejected",
      status_reason: `EVIDENCE_EVENT_DUPLICATE:${g1Events[1]!.event_id}`,
    });
    // 不同对（c→a）不受牵连，正常存活
    expect(g2Events[2]).toMatchObject({ status: "structurally_valid" });
    // 库级存活（非 rejected）同对只记一次
    const livePair = engine.db
      .prepare(
        "SELECT COUNT(*) AS c FROM evidence_events WHERE library_id = 'lib-a' AND event_type = 'corrected' AND source_evidence_id = ? AND target_evidence_id = ? AND status <> 'rejected'",
      )
      .get(b.evidenceId, a.evidenceId) as { c: number };
    expect(livePair.c).toBe(1);
  });

  it("终态原件不阻断：原件 stale 后重提同对正常存活并重新核验", () => {
    const engine = makeEngine();
    const a = seedRecord(engine, "lib-a", "d1");
    const b = seedRecord(engine, "lib-a", "d2");
    seedGroup(engine, "lib-a", "g1", [a.evidenceId, b.evidenceId]);
    const dates = { d1: "2026-01-01", d2: "2026-02-01" };
    runInTx(
      engine,
      "lib-a",
      [
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: b.evidenceId,
          targetEvidenceId: a.evidenceId,
        },
      ],
      dateResolver(dates),
    );
    const original = listEvents(engine, "g1")[0]!;
    expect(original.status).toBe("structurally_valid");

    // 源变化：d1 新观察 → 该事件 stale（终态）
    seedRecord(engine, "lib-a", "d1", { initialBatch: false, contentHash: "hash-d1-v2" });
    const invalidated = runInvalidate(
      engine,
      "lib-a",
      "d1",
      "new_observation",
      dateResolver(dates),
    );
    expect(invalidated.staledEventIds).toEqual([original.event_id]);
    expect(listEvents(engine, "g1")[0]!.status).toBe("stale");

    // 重提同对：终态原件不阻断 → 走完整机器核验落存活新行（非 rejected 重复行）
    const reproposed = runInTx(
      engine,
      "lib-a",
      [
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: b.evidenceId,
          targetEvidenceId: a.evidenceId,
        },
      ],
      dateResolver(dates),
    );
    expect(reproposed).toEqual({ insertedCount: 1, rejectedCount: 0 });
    const rows = listEvents(engine, "g1");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ status: "stale" });
    // 重提行走完整机器核验（正文日期可证先后 → 可追溯存活），绝非 rejected 重复行
    expect(rows[1]).toMatchObject({
      status: "structurally_valid",
      status_reason: "EVIDENCE_EVENT_ORDER_BY_DATE",
      source_evidence_id: b.evidenceId,
      target_evidence_id: a.evidenceId,
    });
  });

  it("依赖歧义不接（两条以目标为源的先前一对）；争议事件不作依据", () => {
    const engine = makeEngine();
    const a = seedRecord(engine, "lib-a", "d1");
    const b = seedRecord(engine, "lib-a", "d2");
    const c = seedRecord(engine, "lib-a", "d3");
    const d = seedRecord(engine, "lib-a", "d4");
    seedGroup(engine, "lib-a", "g1", [a.evidenceId, b.evidenceId, c.evidenceId, d.evidenceId]);
    // 无日期：批内更正全部待核对（争议事件）
    runInTx(engine, "lib-a", [
      {
        groupId: "g1",
        eventType: "corrected",
        sourceEvidenceId: c.evidenceId,
        targetEvidenceId: a.evidenceId,
      },
      {
        groupId: "g1",
        eventType: "corrected",
        sourceEvidenceId: c.evidenceId,
        targetEvidenceId: b.evidenceId,
      },
    ]);
    const disputed = listEvents(engine, "g1");
    expect(disputed.map((row) => row.status)).toEqual(["needs_review", "needs_review"]);
    // d 修正 c：以 c 为源的先前一对有两条 → 歧义不接
    runInTx(engine, "lib-a", [
      {
        groupId: "g1",
        eventType: "corrected",
        sourceEvidenceId: d.evidenceId,
        targetEvidenceId: c.evidenceId,
      },
    ]);
    const rows = listEvents(engine, "g1");
    expect(rows[2]!.depends_on_event_id).toBeNull();
    expect(rows[2]!.status).toBe("needs_review");

    // 争议（needs_review）先前一对不作依据：唯一前序但状态待核对 → 依赖为空
    const fresh = makeEngine();
    const p = seedRecord(fresh, "lib-b", "p1");
    const q = seedRecord(fresh, "lib-b", "p2");
    const r = seedRecord(fresh, "lib-b", "p3");
    seedGroup(fresh, "lib-b", "g1", [p.evidenceId, q.evidenceId, r.evidenceId]);
    runInTx(fresh, "lib-b", [
      {
        groupId: "g1",
        eventType: "corrected",
        sourceEvidenceId: q.evidenceId,
        targetEvidenceId: p.evidenceId,
      },
      {
        groupId: "g1",
        eventType: "corrected",
        sourceEvidenceId: r.evidenceId,
        targetEvidenceId: q.evidenceId,
      },
    ]);
    const disputedRows = listEvents(fresh, "g1");
    expect(disputedRows[0]!.status).toBe("needs_review");
    expect(disputedRows[1]!.depends_on_event_id).toBeNull();
  });

  it("伪造端点与未知组在事务内抛错拒绝", () => {
    const engine = makeEngine();
    const a = seedRecord(engine, "lib-a", "d1");
    const b = seedRecord(engine, "lib-a", "d2");
    seedGroup(engine, "lib-a", "g1", [a.evidenceId, b.evidenceId]);
    const forged = seedRecord(engine, "lib-a", "d3");
    expect(() =>
      runInTx(engine, "lib-a", [
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: forged.evidenceId,
          targetEvidenceId: a.evidenceId,
        },
      ]),
    ).toThrow(/不是本组成员/);
    expect(() =>
      runInTx(engine, "lib-a", [
        {
          groupId: "gX",
          eventType: "observed",
          sourceEvidenceId: a.evidenceId,
          targetEvidenceId: null,
        },
      ]),
    ).toThrow(/候选组不存在/);
    expect(listEvents(engine, "g1")).toHaveLength(0);
  });

  it("同批后续观察（batch_id 相同、非初始批）不得以序号定向：两支说法并存待核对", () => {
    const engine = makeEngine();
    // 同一次实扫加入无日期 C、D：两支交换文件顺序后 batch_id 相同、initial_batch=0。
    const c = seedRecord(engine, "lib-a", "d3", { initialBatch: false, batchId: "scan-2" });
    const d = seedRecord(engine, "lib-a", "d4", { initialBatch: false, batchId: "scan-2" });
    seedGroup(engine, "lib-a", "g1", [c.evidenceId, d.evidenceId]);
    // 第一支文件序：D→C
    runInTx(engine, "lib-a", [
      {
        groupId: "g1",
        eventType: "corrected",
        sourceEvidenceId: d.evidenceId,
        targetEvidenceId: c.evidenceId,
      },
    ]);
    // 第二支（另一组、文件序相反）：C→D
    seedGroup(engine, "lib-a", "g2", [c.evidenceId, d.evidenceId]);
    runInTx(engine, "lib-a", [
      {
        groupId: "g2",
        eventType: "corrected",
        sourceEvidenceId: c.evidenceId,
        targetEvidenceId: d.evidenceId,
      },
    ]);
    const first = listEvents(engine, "g1")[0]!;
    const second = listEvents(engine, "g2")[0]!;
    // 两支都必须待核对（先后不明），绝不按序号得到 ORDER_BY_SEQUENCE / REVERSED_ORDER。
    expect(first).toMatchObject({
      status: "needs_review",
      status_reason: "EVIDENCE_EVENT_ORDER_MISSING",
      depends_on_event_id: null,
    });
    expect(second).toMatchObject({
      status: "needs_review",
      status_reason: "EVIDENCE_EVENT_ORDER_MISSING",
    });

    // 对照：跨批（batch_id 不同）后续观察仍按序号可比——晚批改早批可追溯，反向倒序拒绝。
    const cross = makeEngine();
    const c1 = seedRecord(cross, "lib-b", "x1", { initialBatch: false, batchId: "scan-1" });
    const d1 = seedRecord(cross, "lib-b", "x2", { initialBatch: false, batchId: "scan-2" });
    seedGroup(cross, "lib-b", "g1", [c1.evidenceId, d1.evidenceId]);
    runInTx(cross, "lib-b", [
      {
        groupId: "g1",
        eventType: "corrected",
        sourceEvidenceId: d1.evidenceId,
        targetEvidenceId: c1.evidenceId,
      },
    ]);
    expect(listEvents(cross, "g1")[0]).toMatchObject({
      status: "structurally_valid",
      status_reason: "EVIDENCE_EVENT_ORDER_BY_SEQUENCE",
    });
  });

  it("跨组归属不唯一（目标在别组已有两条存活先前一对）→ 待核不绑定；前序消失不自动提升（保守待核）", () => {
    const engine = makeEngine();
    const a = seedRecord(engine, "lib-a", "d1");
    const b = seedRecord(engine, "lib-a", "d2");
    const c = seedRecord(engine, "lib-a", "d3");
    const d = seedRecord(engine, "lib-a", "d4");
    const dates = { d1: "2026-01-01", d2: "2026-02-01", d3: "2026-03-01", d4: "2026-04-01" };
    // 生产队列补跑组 g2：确有 C→A、C→B（均存活可追溯）
    seedGroup(engine, "lib-a", "g2", [a.evidenceId, b.evidenceId, c.evidenceId]);
    runInTx(
      engine,
      "lib-a",
      [
        {
          groupId: "g2",
          eventType: "corrected",
          sourceEvidenceId: c.evidenceId,
          targetEvidenceId: a.evidenceId,
        },
        {
          groupId: "g2",
          eventType: "corrected",
          sourceEvidenceId: c.evidenceId,
          targetEvidenceId: b.evidenceId,
        },
      ],
      dateResolver(dates),
    );
    // 另一组 g1（不同成员快照）再加 D→C：库级以 C 为源的先前一对有两条 → 归属不唯一
    seedGroup(engine, "lib-a", "g1", [c.evidenceId, d.evidenceId]);
    runInTx(
      engine,
      "lib-a",
      [
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: d.evidenceId,
          targetEvidenceId: c.evidenceId,
        },
      ],
      dateResolver(dates),
    );
    const dcEvent = listEvents(engine, "g1")[0]!;
    // 明确待核（TARGET_AMBIGUOUS），绝不盲选绑定任何一对，也绝不是 structurally_valid。
    expect(dcEvent).toMatchObject({
      status: "needs_review",
      status_reason: "EVIDENCE_EVENT_TARGET_AMBIGUOUS",
      depends_on_event_id: null,
    });

    // 前序消失（A 段失效 → C→A 终态）只减少可选依据，绝不把之前未确定的依赖自动
    // 提升为已定（fix3b B：归属未定家族只降不升，避免旧对消失后选错）。
    seedRecord(engine, "lib-a", "d1", { initialBatch: false, contentHash: "hash-d1-v2" });
    const result = runInvalidate(engine, "lib-a", "d1", "new_observation", dateResolver(dates));
    const g2Events = listEvents(engine, "g2");
    expect(g2Events.find((row) => row.target_evidence_id === a.evidenceId)).toMatchObject({
      status: "stale",
    });
    expect(result.revalidatedEventIds).not.toContain(dcEvent.event_id);
    expect(listEvents(engine, "g1").find((row) => row.event_id === dcEvent.event_id)).toMatchObject(
      {
        status: "needs_review",
        status_reason: "EVIDENCE_EVENT_TARGET_AMBIGUOUS",
        depends_on_event_id: null,
      },
    );
  });

  it("跨组唯一前序不可绑定：D→C 依赖未定保守待核，旧对（C→A）消失后仍待核不提升", () => {
    const engine = makeEngine();
    const a = seedRecord(engine, "lib-a", "d1");
    const c = seedRecord(engine, "lib-a", "d3");
    const d = seedRecord(engine, "lib-a", "d4");
    const dates = { d1: "2026-01-01", d3: "2026-03-01", d4: "2026-04-01" };
    // 实扫先 C→A（g2），后新增 D→C（g1，不同成员快照）——depends_on 是同组外键。
    seedGroup(engine, "lib-a", "g2", [a.evidenceId, c.evidenceId]);
    runInTx(
      engine,
      "lib-a",
      [
        {
          groupId: "g2",
          eventType: "corrected",
          sourceEvidenceId: c.evidenceId,
          targetEvidenceId: a.evidenceId,
        },
      ],
      dateResolver(dates),
    );
    seedGroup(engine, "lib-a", "g1", [c.evidenceId, d.evidenceId]);
    runInTx(
      engine,
      "lib-a",
      [
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: d.evidenceId,
          targetEvidenceId: c.evidenceId,
        },
      ],
      dateResolver(dates),
    );
    const dcEvent = listEvents(engine, "g1")[0]!;
    // 跨组唯一前序也不能当已绑定：明确待核（UNBINDABLE）、零绑定、绝非 structurally_valid。
    expect(dcEvent).toMatchObject({
      status: "needs_review",
      status_reason: "EVIDENCE_EVENT_TARGET_UNBINDABLE",
      depends_on_event_id: null,
    });
    // 删除 A（来源删除失效 C→A）：D→C 不因旧对消失自动提升，也不被级联误伤。
    runInvalidate(engine, "lib-a", "d1", "source_deleted", dateResolver(dates));
    expect(listEvents(engine, "g2")[0]).toMatchObject({ status: "stale" });
    expect(listEvents(engine, "g1")[0]).toMatchObject({
      status: "needs_review",
      status_reason: "EVIDENCE_EVENT_TARGET_UNBINDABLE",
    });
  });

  it("同组第二对晚到：原绑定不再唯一，重查退回待核（避免选错）；已有明确依赖在其唯一时可沿用", () => {
    const engine = makeEngine();
    const a = seedRecord(engine, "lib-a", "d1");
    const b = seedRecord(engine, "lib-a", "d2");
    const c = seedRecord(engine, "lib-a", "d3");
    const d = seedRecord(engine, "lib-a", "d4");
    const dates = { d1: "2026-01-01", d2: "2026-02-01", d3: "2026-03-01", d4: "2026-04-01" };
    // 同组 g1：先 C→A（D 的唯一可绑定前序），再 D→C（自动接 depends_on）。
    seedGroup(engine, "lib-a", "g1", [a.evidenceId, c.evidenceId, d.evidenceId]);
    runInTx(
      engine,
      "lib-a",
      [
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: c.evidenceId,
          targetEvidenceId: a.evidenceId,
        },
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: d.evidenceId,
          targetEvidenceId: c.evidenceId,
        },
      ],
      dateResolver(dates),
    );
    const caEvent = listEvents(engine, "g1").find(
      (row) => row.source_evidence_id === c.evidenceId,
    )!;
    const dcEvent = listEvents(engine, "g1").find(
      (row) => row.source_evidence_id === d.evidenceId,
    )!;
    expect(caEvent.status).toBe("structurally_valid");
    // 已有明确依赖可沿用：唯一可绑定前序照常自动接。
    expect(dcEvent).toMatchObject({
      status: "structurally_valid",
      depends_on_event_id: caEvent.event_id,
    });
    // 同组第二对晚到（C→B）：W3 同组更新口径补成员后按对补事件，原绑定不再唯一——
    // 经组内未上事件的成员（F）新观察触发全组重验：D→C 退回待核（避免选错）。
    const f = seedRecord(engine, "lib-a", "d5");
    engine.db
      .prepare(
        "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES ('g1', 'lib-a', ?)",
      )
      .run(b.evidenceId);
    runInTx(
      engine,
      "lib-a",
      [
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: c.evidenceId,
          targetEvidenceId: b.evidenceId,
        },
      ],
      dateResolver(dates),
    );
    engine.db
      .prepare(
        "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES ('g1', 'lib-a', ?)",
      )
      .run(f.evidenceId);
    runInvalidate(engine, "lib-a", "d5", "new_observation", dateResolver(dates));
    expect(listEvents(engine, "g1").find((row) => row.event_id === dcEvent.event_id)).toMatchObject(
      {
        status: "needs_review",
        status_reason: "EVIDENCE_EVENT_REVALIDATED:EVIDENCE_EVENT_TARGET_AMBIGUOUS",
      },
    );
    // 原绑定字段保留（协议与表零变更），状态为待核。
    expect(
      listEvents(engine, "g1").find((row) => row.event_id === dcEvent.event_id)
        ?.depends_on_event_id,
    ).toBe(caEvent.event_id);
  });

  it("来源删除（source_deleted）持久失效：被删端点相关对转 stale 并级联下游，独立部分保留", () => {
    const engine = makeEngine();
    const a = seedRecord(engine, "lib-a", "d1");
    const b = seedRecord(engine, "lib-a", "d2");
    const c = seedRecord(engine, "lib-a", "d3");
    const d = seedRecord(engine, "lib-a", "d4");
    const dates = { d1: "2026-01-01", d2: "2026-02-01", d3: "2026-03-01", d4: "2026-04-01" };
    seedGroup(engine, "lib-a", "g1", [a.evidenceId, b.evidenceId, c.evidenceId, d.evidenceId]);
    runInTx(
      engine,
      "lib-a",
      [
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: c.evidenceId,
          targetEvidenceId: a.evidenceId,
        },
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: c.evidenceId,
          targetEvidenceId: b.evidenceId,
        },
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: d.evidenceId,
          targetEvidenceId: c.evidenceId,
        },
      ],
      dateResolver(dates),
    );
    const [caPair, cbPair] = listEvents(engine, "g1");
    expect(caPair!.status).toBe("structurally_valid");
    expect(cbPair!.status).toBe("structurally_valid");

    // 删除 B：只有 B 相关的 C→B 转 stale（终态），其余保留（晚班独立判断不连坐）。
    const deleteB = runInvalidate(engine, "lib-a", "d2", "source_deleted", dateResolver(dates));
    expect(deleteB.staledEventIds).toEqual([cbPair!.event_id]);
    expect(listEvents(engine, "g1").find((row) => row.event_id === cbPair!.event_id)).toMatchObject(
      {
        status: "stale",
        status_reason: "EVIDENCE_EVENT_SOURCE_CHANGED:source_deleted:d2",
      },
    );
    expect(listEvents(engine, "g1").find((row) => row.event_id === caPair!.event_id)).toMatchObject(
      { status: "structurally_valid" },
    );
    // 幂等：重复触发零变化（终态不重写）。
    expect(runInvalidate(engine, "lib-a", "d2", "source_deleted", dateResolver(dates))).toEqual({
      staledEventIds: [],
      revalidatedEventIds: [],
      downgradedGroupIds: [],
    });

    // 删除 A：C→A 转 stale；唯一存活前序归一后，原待核 D→C 按当前事实重验解除待核。
    const deleteA = runInvalidate(engine, "lib-a", "d1", "source_deleted", dateResolver(dates));
    expect(deleteA.staledEventIds).toEqual([caPair!.event_id]);
    expect(listEvents(engine, "g1").find((row) => row.event_id === caPair!.event_id)).toMatchObject(
      {
        status: "stale",
        status_reason: "EVIDENCE_EVENT_SOURCE_CHANGED:source_deleted:d1",
      },
    );

    // 单成员组随来源删除整组降级（存活成员不足两成员，保留机器原因可追溯）。
    const solo = makeEngine();
    const p = seedRecord(solo, "lib-b", "p1");
    const q = seedRecord(solo, "lib-b", "p2");
    const soloDates = { p1: "2026-01-01", p2: "2026-02-01" };
    seedGroup(solo, "lib-b", "g-solo", [p.evidenceId, q.evidenceId]);
    runInTx(
      solo,
      "lib-b",
      [
        {
          groupId: "g-solo",
          eventType: "corrected",
          sourceEvidenceId: q.evidenceId,
          targetEvidenceId: p.evidenceId,
        },
      ],
      dateResolver(soloDates),
    );
    const soloResult = runInvalidate(
      solo,
      "lib-b",
      "p2",
      "source_deleted",
      dateResolver(soloDates),
    );
    expect(soloResult.downgradedGroupIds).toEqual(["g-solo"]);
    const soloGroup = solo.db
      .prepare("SELECT status, status_reason, topic FROM evidence_groups WHERE group_id = 'g-solo'")
      .get() as { status: string; status_reason: string; topic: string };
    expect(soloGroup.status).toBe("stale");
    expect(soloGroup.status_reason).toBe("EVIDENCE_GROUP_SOURCE_CHANGED:source_deleted:p2");
    expect(soloGroup.topic).toBe("主题");
  });
});

describe("core/collab-evidence-event-invalidate（源变化失效降级）", () => {
  it("新观察失效精确到对：A 失效只撤相关事件并级联依赖下游；独立部分保留；组存活不降级", () => {
    const engine = makeEngine();
    const a = seedRecord(engine, "lib-a", "d1");
    const c = seedRecord(engine, "lib-a", "d3");
    const d = seedRecord(engine, "lib-a", "d4");
    seedGroup(engine, "lib-a", "g1", [a.evidenceId, c.evidenceId, d.evidenceId]);
    const dates = { d1: "2026-01-01", d3: "2026-03-01", d4: "2026-04-01" };
    runInTx(
      engine,
      "lib-a",
      [
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: c.evidenceId,
          targetEvidenceId: a.evidenceId,
        },
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: d.evidenceId,
          targetEvidenceId: c.evidenceId,
        },
      ],
      dateResolver(dates),
    );
    const [caPair, dcPair] = listEvents(engine, "g1");
    expect(dcPair!.depends_on_event_id).toBe(caPair!.event_id);

    // d1 新观察（哈希变化）
    seedRecord(engine, "lib-a", "d1", { initialBatch: false, contentHash: "hash-d1-v2" });
    const result = runInvalidate(engine, "lib-a", "d1", "new_observation", dateResolver(dates));
    expect([...result.staledEventIds].sort()).toEqual([caPair!.event_id, dcPair!.event_id].sort());
    const rows = listEvents(engine, "g1");
    expect(rows[0]).toMatchObject({
      status: "stale",
      status_reason: "EVIDENCE_EVENT_SOURCE_CHANGED:new_observation:d1",
      rationale: "",
    });
    // 级联撤依赖下游（C→A 失效 → 依赖该对的 D→C 一并撤下）
    expect(rows[1]).toMatchObject({
      status: "stale",
      status_reason: `EVIDENCE_EVENT_DEPENDENCY_STALE:${caPair!.event_id}`,
    });
    // 存活成员 c、d（各自文档最新观察）= 2 → 组不降级，主题与状态保留
    const group = engine.db
      .prepare("SELECT status, status_reason, topic FROM evidence_groups WHERE group_id = 'g1'")
      .get() as { status: string; status_reason: string; topic: string };
    expect(group).toEqual({ status: "needs_review", status_reason: "", topic: "主题" });
    // 幂等：重复触发零变化
    expect(runInvalidate(engine, "lib-a", "d1", "new_observation", dateResolver(dates))).toEqual({
      staledEventIds: [],
      revalidatedEventIds: [],
      downgradedGroupIds: [],
    });
  });

  it("C 失效撤 C 参与的事件（直接）及仅依赖 C→X 对的下游事件（级联）", () => {
    const engine = makeEngine();
    const b = seedRecord(engine, "lib-a", "d2");
    const c = seedRecord(engine, "lib-a", "d3");
    const d = seedRecord(engine, "lib-a", "d4");
    const g = seedRecord(engine, "lib-a", "d5");
    seedGroup(engine, "lib-a", "g1", [b.evidenceId, c.evidenceId, d.evidenceId, g.evidenceId]);
    const dates = { d2: "2026-02-01", d3: "2026-03-01", d4: "2026-04-01", d5: "2026-05-01" };
    runInTx(
      engine,
      "lib-a",
      [
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: c.evidenceId,
          targetEvidenceId: b.evidenceId,
        },
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: d.evidenceId,
          targetEvidenceId: c.evidenceId,
        },
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: g.evidenceId,
          targetEvidenceId: d.evidenceId,
        },
      ],
      dateResolver(dates),
    );
    const [cbPair, dcPair, gdPair] = listEvents(engine, "g1");
    expect(dcPair!.depends_on_event_id).toBe(cbPair!.event_id);
    expect(gdPair!.depends_on_event_id).toBe(dcPair!.event_id);

    const result = runInvalidate(engine, "lib-a", "d3", "visibility_revoked", dateResolver(dates));
    // C 参与的两条（作为源 c→b、作为目标 d→c）直接失效；g→d 不引用 d3，仅因依赖 d→c 级联
    expect([...result.staledEventIds].sort()).toEqual(
      [cbPair!.event_id, dcPair!.event_id, gdPair!.event_id].sort(),
    );
    const rows = listEvents(engine, "g1");
    expect(rows[0]!.status_reason).toBe("EVIDENCE_EVENT_SOURCE_CHANGED:visibility_revoked:d3");
    expect(rows[1]!.status_reason).toBe("EVIDENCE_EVENT_SOURCE_CHANGED:visibility_revoked:d3");
    expect(rows[2]!.status_reason).toBe(`EVIDENCE_EVENT_DEPENDENCY_STALE:${dcPair!.event_id}`);
    // 存活成员 b、d、g = 3 → 不降级
    expect(result.downgradedGroupIds).toEqual([]);
  });

  it("独立部分保留并按当前事实重验：日期事实变化翻转状态并留重验机器原因", () => {
    const engine = makeEngine();
    const a = seedRecord(engine, "lib-a", "d1");
    const b = seedRecord(engine, "lib-a", "d2");
    const c = seedRecord(engine, "lib-a", "d3");
    seedGroup(engine, "lib-a", "g1", [a.evidenceId, b.evidenceId, c.evidenceId]);
    const datesBefore = { d1: "2026-01-01", d2: "2026-02-01", d3: "2026-03-01" };
    runInTx(
      engine,
      "lib-a",
      [
        {
          groupId: "g1",
          eventType: "observed",
          sourceEvidenceId: b.evidenceId,
          targetEvidenceId: null,
        },
        {
          groupId: "g1",
          eventType: "corrected",
          sourceEvidenceId: c.evidenceId,
          targetEvidenceId: b.evidenceId,
        },
      ],
      dateResolver(datesBefore),
    );
    const [observedB, cbPair] = listEvents(engine, "g1");
    expect(cbPair!.status).toBe("structurally_valid");

    // d1 新观察；重验用变化后的正文日期（c 早于 b → 与更正结论矛盾）
    seedRecord(engine, "lib-a", "d1", { initialBatch: false, contentHash: "hash-d1-v2" });
    const datesAfter = { d1: "2026-03-01", d2: "2026-02-01", d3: "2026-01-01" };
    const result = runInvalidate(
      engine,
      "lib-a",
      "d1",
      "new_observation",
      dateResolver(datesAfter),
    );
    // 独立事件 c→b 被重验翻转；observed 基线状态不变（不产生重验行）
    expect(result.revalidatedEventIds).toEqual([cbPair!.event_id]);
    const rows = listEvents(engine, "g1");
    expect(rows.find((row) => row.event_id === cbPair!.event_id)).toMatchObject({
      status: "needs_review",
      status_reason: "EVIDENCE_EVENT_REVALIDATED:EVIDENCE_EVENT_TIME_CONTRADICTION",
    });
    expect(rows.find((row) => row.event_id === observedB!.event_id)).toMatchObject({
      status: "structurally_valid",
      status_reason: "EVIDENCE_EVENT_BASELINE_OBSERVED",
    });
    expect(result.staledEventIds).toEqual([]);
  });

  it("组存活成员不足两成员整组降级：新观察保留主题只置 stale；排除触发整组清空", () => {
    const engine = makeEngine();
    const a = seedRecord(engine, "lib-a", "d1");
    const b = seedRecord(engine, "lib-a", "d2");
    seedGroup(engine, "lib-a", "g1", [a.evidenceId, b.evidenceId]);
    runInTx(engine, "lib-a", [
      {
        groupId: "g1",
        eventType: "observed",
        sourceEvidenceId: a.evidenceId,
        targetEvidenceId: null,
      },
    ]);

    seedRecord(engine, "lib-a", "d1", { initialBatch: false, contentHash: "hash-d1-v2" });
    const result = runInvalidate(engine, "lib-a", "d1", "new_observation");
    expect(result.downgradedGroupIds).toEqual(["g1"]);
    // 新观察严重度：只置 stale 并留机器原因；主题与指纹保留（历史可追溯）
    const group = engine.db
      .prepare(
        "SELECT status, status_reason, topic, model_id, input_set_hash, analysis_status FROM evidence_groups WHERE group_id = 'g1'",
      )
      .get() as {
      status: string;
      status_reason: string;
      topic: string;
      model_id: string;
      input_set_hash: string;
      analysis_status: string;
    };
    expect(group.status).toBe("stale");
    expect(group.status_reason).toBe("EVIDENCE_GROUP_SOURCE_CHANGED:new_observation:d1");
    expect(group.topic).toBe("主题");
    expect(group.model_id).toBe("fp-1");
    expect(group.analysis_status).toBe("analyzed");

    // 排除触发：成员文档被排除 → 存活成员只剩 b（1 < 2）→ 整组清空（W2 口径）
    sanitizeExcludedDocumentInTx(
      engine,
      "lib-a",
      "d2",
      maskedExcludedPath("d2"),
      "2026-12-22T02:00:00.000Z",
    );
    const wiped = engine.db
      .prepare(
        "SELECT status, status_reason, topic, model_id, input_set_hash, analysis_status FROM evidence_groups WHERE group_id = 'g1'",
      )
      .get() as {
      status: string;
      status_reason: string;
      topic: string;
      model_id: string;
      input_set_hash: string;
      analysis_status: string;
    };
    expect(wiped.status).toBe("stale");
    expect(wiped.topic).toBe("");
    expect(wiped.model_id).toBe("");
    expect(wiped.input_set_hash).toBe("");
    expect(wiped.analysis_status).toBe("invalid");
    expect(wiped.status_reason).toContain("已被主动排除");
  });

  it("排除清理精确到对：独立事件与组（存活两成员）保留；受影响组水位精确删除", () => {
    const engine = makeEngine();
    const a = seedRecord(engine, "lib-a", "d1");
    const b = seedRecord(engine, "lib-a", "d2");
    const c = seedRecord(engine, "lib-a", "d3");
    seedGroup(engine, "lib-a", "g-mixed", [a.evidenceId, b.evidenceId, c.evidenceId]);
    seedGroup(engine, "lib-a", "g-other", [b.evidenceId, c.evidenceId]);
    // b（04-01）晚于 c（03-01）、c 晚于 a（01-01）：两条更正均可追溯
    const dates = { d1: "2026-01-01", d2: "2026-04-01", d3: "2026-03-01" };
    // 先写独立事件 b→c（写时无以 c 为源的先前一对 → 无依赖），再写 c→a；
    // g-other 用 observed 基线（同库其他组零波及的对照）
    runInTx(
      engine,
      "lib-a",
      [
        {
          groupId: "g-mixed",
          eventType: "corrected",
          sourceEvidenceId: b.evidenceId,
          targetEvidenceId: c.evidenceId,
        },
        {
          groupId: "g-mixed",
          eventType: "corrected",
          sourceEvidenceId: c.evidenceId,
          targetEvidenceId: a.evidenceId,
        },
        {
          groupId: "g-other",
          eventType: "observed",
          sourceEvidenceId: b.evidenceId,
          targetEvidenceId: null,
        },
      ],
      dateResolver(dates),
    );
    seedWatermark(engine, "lib-a", "g-mixed", "set-mixed");
    seedWatermark(engine, "lib-a", "g-other", "set-other");

    // W2 只存定位与哈希：本次清理统计的是真实清掉的原文行（本夹具零原文 → 返回 0）；
    // 日期解析器须透传（重验缺日期会把「批内正文日期可证」误判为「先后不明」）。
    sanitizeExcludedDocumentInTx(
      engine,
      "lib-a",
      "d1",
      maskedExcludedPath("d1"),
      "2026-12-22T03:00:00.000Z",
      { resolveEventDate: dateResolver(dates) },
    );
    const rows = engine.db
      .prepare(
        "SELECT event_id, status, status_reason FROM evidence_events WHERE group_id = 'g-mixed' ORDER BY event_id",
      )
      .all() as Array<{ event_id: string; status: string; status_reason: string }>;
    const staleRows = rows.filter((row) => row.status === "stale");
    const liveRows = rows.filter((row) => row.status !== "stale");
    // 只撤引用 d1 记录的事件（c→a 的 target 为 a），独立事件 b→c 保留
    expect(staleRows).toHaveLength(1);
    expect(staleRows[0]!.status_reason).toBe("EVIDENCE_EVENT_SOURCE_CHANGED:excluded:d1");
    expect(liveRows).toHaveLength(1);
    expect(liveRows[0]!.status).toBe("structurally_valid");
    // 存活成员 b、c = 2 → 混合组不整组清空
    const mixedGroup = engine.db
      .prepare("SELECT status, topic FROM evidence_groups WHERE group_id = 'g-mixed'")
      .get() as { status: string; topic: string };
    expect(mixedGroup).toEqual({ status: "needs_review", topic: "主题" });
    // 受影响组水位删除；他组水位与事件保留
    expect(
      (
        engine.db
          .prepare(
            "SELECT COUNT(*) AS c FROM evidence_watermarks WHERE input_set_hash = 'set-mixed'",
          )
          .get() as { c: number }
      ).c,
    ).toBe(0);
    expect(
      (
        engine.db
          .prepare(
            "SELECT COUNT(*) AS c FROM evidence_watermarks WHERE input_set_hash = 'set-other'",
          )
          .get() as { c: number }
      ).c,
    ).toBe(1);
    const otherEvents = engine.db
      .prepare("SELECT status FROM evidence_events WHERE group_id = 'g-other'")
      .all() as Array<{ status: string }>;
    expect(otherEvents).toEqual([{ status: "structurally_valid" }]);
  });
});

/** 失效引擎事务包装（与采集层同口径：单事务原子提交）。 */
function runInvalidate(
  engine: CollabSqliteEngine,
  libraryId: string,
  documentId: string,
  trigger: "new_observation" | "visibility_revoked" | "excluded" | "source_deleted",
  resolveEventDate?: EvidenceEventDateResolver,
) {
  const tx = engine.db.transaction(() =>
    invalidateEventsForChangedDocumentInTx(
      engine,
      libraryId,
      documentId,
      trigger,
      "2026-12-22T01:30:00.000Z",
      {
        resolveEventDate,
      },
    ),
  );
  return tx();
}
