import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import {
  EVIDENCE_INITIAL_BATCH_ID,
  createEvidenceWriter,
  isExcludedMaskedPath,
  maskedExcludedPath,
} from "../../src/core/collab-evidence-ops.js";
import { CollabSqliteEngine } from "../../src/core/collab-sqlite-ops.js";
import { recordScanCallbackFailure } from "../../src/domains/documents/scan-callback-log.js";

/**
 * v3.7 W2 历史证据写入层单元回归（ADR-118 / ADR-119）：
 * - 序号与观察行、片段行同事务分配，单调递增且失败无空洞；
 * - 绑定库 ID 随写入器固定（不读全局活动库），句柄关闭后晚到写入拒绝；
 * - 排除清理幂等：excerpt 置空串、relative_path 换不可能匹配真实文件的脱敏标识，
 *   组理由/指纹、事件理由（转 stale）与库内水位按关联最小清除，哈希与序号保留；
 * - 历史起点仅在八表为空时记一行，恢复新包（已有观察）零插入。
 * 全部夹具跑 `os.tmpdir()`。
 */

const engines: CollabSqliteEngine[] = [];
const tmpDirs: string[] = [];

afterEach(() => {
  for (const engine of engines.splice(0)) {
    engine.close();
  }
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeEngine(): { engine: CollabSqliteEngine; realDir: string } {
  const vault = createTempVault("cheeses-evidence-ops-");
  tmpDirs.push(vault.dir);
  const engine = CollabSqliteEngine.open(vault.realDir);
  engines.push(engine);
  return { engine, realDir: vault.realDir };
}

/** 预置一条带片段的观察（供排除清理级联用）。 */
function seedObservation(
  engine: CollabSqliteEngine,
  libraryId: string,
  documentId: string,
  excerpt = "原文句子。",
): { evidenceId: string; sequence: number } {
  const writer = createEvidenceWriter({ collab: engine, libraryId });
  const { sourceSequence } = writer.recordObservation({
    documentId,
    relativePath: `notes/${documentId}.md`,
    contentHash: `hash-${documentId}`,
    batchId: EVIDENCE_INITIAL_BATCH_ID,
    initialBatch: true,
    fragments: [
      {
        documentId,
        contentHash: `hash-${documentId}`,
        startLine: 3,
        endLine: 3,
        rangeHash: `range-${documentId}`,
        excerptSha256: `sha-${documentId}`,
      },
    ],
    observedAt: "2026-12-22T00:00:00.000Z",
  });
  const record = engine.db
    .prepare(
      "SELECT evidence_id FROM evidence_records WHERE library_id = ? AND document_id = ? AND source_sequence = ?",
    )
    .get(libraryId, documentId, sourceSequence) as { evidence_id: string };
  engine.db
    .prepare("UPDATE evidence_records SET excerpt = ? WHERE evidence_id = ? AND library_id = ?")
    .run(excerpt, record.evidence_id, libraryId);
  return { evidenceId: record.evidence_id, sequence: sourceSequence };
}

/** 预置候选组 + 成员 + 事件 + 水位（W1 结构，供清理级联断言）。 */
function seedGroupAndWatermark(
  engine: CollabSqliteEngine,
  libraryId: string,
  evidenceId: string,
  sequence: number,
  groupId = "group-1",
  inputSetHash = "set-hash",
): void {
  engine.db
    .prepare(
      `INSERT INTO evidence_groups (
         group_id, library_id, topic, target_ref, rationale, status, status_reason,
         analysis_status, analysis_reason, model_id, prompt_ver, input_set_hash, output_ver,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'valid', '', 'pending', '', '', '', '', '', ?, ?)`,
    )
    .run(
      groupId,
      libraryId,
      "主题",
      "R24-001",
      "组理由原文",
      "2026-12-22T00:00:00.000Z",
      "2026-12-22T00:00:00.000Z",
    );
  engine.db
    .prepare(
      "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES (?, ?, ?)",
    )
    .run(groupId, libraryId, evidenceId);
  engine.db
    .prepare(
      `INSERT INTO evidence_events (
         event_id, library_id, group_id, event_type, status, status_reason,
         source_evidence_id, source_sequence, rationale, created_at
       ) VALUES (?, ?, ?, 'observed', 'proposed', '', ?, ?, '事件理由原文', ?)`,
    )
    .run(`event-${groupId}`, libraryId, groupId, evidenceId, sequence, "2026-12-22T00:00:00.000Z");
  engine.db
    .prepare("UPDATE evidence_groups SET input_set_hash = ? WHERE group_id = ? AND library_id = ?")
    .run(inputSetHash, groupId, libraryId);
  engine.db
    .prepare(
      "INSERT INTO evidence_watermarks (library_id, input_set_hash, output_ver, completed_at) VALUES (?, ?, ?, ?)",
    )
    .run(libraryId, inputSetHash, "v1", "2026-12-22T00:00:00.000Z");
}

describe("v3.7 W2 历史证据写入层", () => {
  it("序号与观察、片段同事务分配且每库单调递增；跨库序号独立", () => {
    const { engine } = makeEngine();
    const writerA = createEvidenceWriter({ collab: engine, libraryId: "lib-A" });
    const writerB = createEvidenceWriter({ collab: engine, libraryId: "lib-B" });
    for (let i = 1; i <= 3; i += 1) {
      const result = writerA.recordObservation({
        documentId: `doc-${i}`,
        relativePath: `notes/doc-${i}.md`,
        contentHash: `hash-${i}`,
        batchId: EVIDENCE_INITIAL_BATCH_ID,
        initialBatch: true,
        fragments: [
          {
            documentId: `doc-${i}`,
            contentHash: `hash-${i}`,
            startLine: 1,
            endLine: 2,
            rangeHash: `range-${i}`,
            excerptSha256: `sha-${i}`,
          },
        ],
        observedAt: "2026-12-22T00:00:00.000Z",
      });
      expect(result.sourceSequence).toBe(i);
    }
    expect(
      writerB.recordObservation({
        documentId: "doc-1",
        relativePath: "notes/doc-1.md",
        contentHash: "hash-1",
        batchId: EVIDENCE_INITIAL_BATCH_ID,
        initialBatch: true,
        fragments: [],
        observedAt: "2026-12-22T00:00:01.000Z",
      }).sourceSequence,
    ).toBe(1);

    expect(
      (
        engine.db
          .prepare("SELECT COUNT(*) AS count FROM evidence_records WHERE library_id = 'lib-A'")
          .get() as { count: number }
      ).count,
    ).toBe(3);
    // 片段行与观察行的身份四元组一致，excerpt 恒为空串（W2 只存定位与哈希）。
    const fragment = engine.db
      .prepare(
        "SELECT excerpt, source_sequence, content_hash FROM evidence_records WHERE library_id = 'lib-A' AND source_sequence = 2",
      )
      .get() as { excerpt: string; source_sequence: number; content_hash: string };
    expect(fragment.excerpt).toBe("");
    expect(fragment.content_hash).toBe("hash-2");
  });

  it("写入器绑定库 ID 落库；句柄关闭后晚到写入拒绝且零落库", () => {
    const { engine } = makeEngine();
    const writer = createEvidenceWriter({ collab: engine, libraryId: "lib-target" });
    writer.recordObservation({
      documentId: "doc-1",
      relativePath: "notes/doc-1.md",
      contentHash: "hash-1",
      batchId: EVIDENCE_INITIAL_BATCH_ID,
      initialBatch: true,
      fragments: [],
      observedAt: "2026-12-22T00:00:00.000Z",
    });
    expect(
      (
        engine.db.prepare("SELECT DISTINCT library_id AS id FROM source_versions").get() as {
          id: string;
        }
      ).id,
    ).toBe("lib-target");

    engine.close();
    expect(() =>
      writer.recordObservation({
        documentId: "doc-2",
        relativePath: "notes/doc-2.md",
        contentHash: "hash-2",
        batchId: "scan-x",
        initialBatch: false,
        fragments: [],
        observedAt: "2026-12-22T00:00:02.000Z",
      }),
    ).toThrow(/运行态已关闭/);
    expect(() => writer.getLatestObservation("doc-2")).toThrow(/运行态已关闭/);
  });

  it("排除清理幂等且彻底：含仅定位行、组主题/目标/理由/指纹清空、关联水位精确删除、他组水位保留", () => {
    const { engine } = makeEngine();
    const writer = createEvidenceWriter({ collab: engine, libraryId: "lib-A" });
    const { evidenceId, sequence } = seedObservation(engine, "lib-A", "doc-1");
    seedGroupAndWatermark(engine, "lib-A", evidenceId, sequence);
    // 同库另一文档的组与水位（不被本次排除波及）
    const other = seedObservation(engine, "lib-A", "doc-2");
    seedGroupAndWatermark(
      engine,
      "lib-A",
      other.evidenceId,
      other.sequence,
      "group-2",
      "set-hash-2",
    );
    // doc-1 再补一条仅定位（excerpt 已空）的观察行（级联不得按 excerpt 非空筛选）
    writer.recordObservation({
      documentId: "doc-1",
      relativePath: "notes/doc-1.md",
      contentHash: "hash-doc-1-b",
      batchId: "scan-x",
      initialBatch: false,
      fragments: [],
      observedAt: "2026-12-22T00:30:00.000Z",
    });

    const cleared = writer.sanitizeExcludedDocument("doc-1", "2026-12-22T01:00:00.000Z");
    expect(cleared).toBe(1); // 仅统计本次清掉原文的行；仅定位行同样参与级联
    // 幂等：二次清理零变化
    expect(writer.sanitizeExcludedDocument("doc-1", "2026-12-22T01:00:01.000Z")).toBe(0);

    const observations = engine.db
      .prepare(
        "SELECT relative_path, content_hash, excerpt_count FROM source_versions WHERE library_id = 'lib-A' AND document_id = 'doc-1'",
      )
      .all() as Array<{ relative_path: string; content_hash: string; excerpt_count: number }>;
    expect(observations).toHaveLength(2);
    for (const observation of observations) {
      expect(observation.relative_path).toBe(maskedExcludedPath("doc-1"));
      expect(observation.content_hash).toMatch(/^hash-doc-1/);
    }

    const record = engine.db
      .prepare(
        "SELECT excerpt, range_hash, source_sequence FROM evidence_records WHERE library_id = 'lib-A' AND document_id = 'doc-1' AND source_sequence = ?",
      )
      .get(sequence) as { excerpt: string; range_hash: string; source_sequence: number };
    expect(record.excerpt).toBe("");
    expect(record.range_hash).toBe("range-doc-1");
    expect(record.source_sequence).toBe(sequence);

    const group = engine.db
      .prepare(
        "SELECT topic, target_ref, rationale, status, analysis_status, model_id, input_set_hash FROM evidence_groups WHERE group_id = 'group-1'",
      )
      .get() as {
      topic: string;
      target_ref: string;
      rationale: string;
      status: string;
      analysis_status: string;
      model_id: string;
      input_set_hash: string;
    };
    expect(group.topic).toBe("");
    expect(group.target_ref).toBe("");
    expect(group.rationale).toBe("");
    expect(group.status).toBe("stale");
    expect(group.analysis_status).toBe("invalid");
    expect(group.model_id).toBe("");
    expect(group.input_set_hash).toBe("");

    const event = engine.db
      .prepare("SELECT status, rationale FROM evidence_events WHERE event_id = 'event-group-1'")
      .get() as { status: string; rationale: string };
    expect(event.status).toBe("stale");
    expect(event.rationale).toBe("");

    // 受影响组的水位被精确删除；同库其他组的水位与内容保留
    expect(
      (
        engine.db
          .prepare(
            "SELECT COUNT(*) AS count FROM evidence_watermarks WHERE input_set_hash = 'set-hash'",
          )
          .get() as { count: number }
      ).count,
    ).toBe(0);
    expect(
      (
        engine.db
          .prepare(
            "SELECT COUNT(*) AS count FROM evidence_watermarks WHERE input_set_hash = 'set-hash-2'",
          )
          .get() as { count: number }
      ).count,
    ).toBe(1);
    const otherGroup = engine.db
      .prepare(
        "SELECT topic, status, input_set_hash FROM evidence_groups WHERE group_id = 'group-2'",
      )
      .get() as { topic: string; status: string; input_set_hash: string };
    expect(otherGroup).toEqual({ topic: "主题", status: "valid", input_set_hash: "set-hash-2" });
  });

  it("已脱敏的排除记录移动不得复活定位", () => {
    const { engine } = makeEngine();
    const writer = createEvidenceWriter({ collab: engine, libraryId: "lib-A" });
    seedObservation(engine, "lib-A", "doc-1");
    writer.sanitizeExcludedDocument("doc-1", "2026-12-22T01:00:00.000Z");
    writer.updateObservationLocation("doc-1", "notes/elsewhere.md");
    expect(writer.getLatestObservation("doc-1")?.relative_path).toBe(maskedExcludedPath("doc-1"));
  });

  it("初始批边界持久化：无起点无观察先登记 initial_batch；有起点直接沿用；有观察无起点按最早观察兜底零插入", () => {
    const { engine } = makeEngine();
    const writer = createEvidenceWriter({ collab: engine, libraryId: "lib-A" });
    // ① 首次采集尝试：先落边界行再返回当前时间
    expect(writer.getInitialBoundary("2026-12-22T00:00:00.000Z")).toBe("2026-12-22T00:00:00.000Z");
    expect(
      engine.db
        .prepare("SELECT reason FROM evidence_history_starts WHERE library_id = 'lib-A'")
        .get(),
    ).toEqual({ reason: "initial_batch" });
    // ② 已有起点：沿用其时间，不重复插入
    expect(writer.getInitialBoundary("2026-12-22T02:00:00.000Z")).toBe("2026-12-22T00:00:00.000Z");
    expect(
      (
        engine.db
          .prepare(
            "SELECT COUNT(*) AS count FROM evidence_history_starts WHERE library_id = 'lib-A'",
          )
          .get() as { count: number }
      ).count,
    ).toBe(1);
    // ③ 恢复新包（有观察、无起点）：按最早观察兜底，零插入
    const other = createEvidenceWriter({ collab: engine, libraryId: "lib-B" });
    other.recordObservation({
      documentId: "doc-1",
      relativePath: "notes/doc-1.md",
      contentHash: "hash-1",
      batchId: "scan-x",
      initialBatch: false,
      fragments: [],
      observedAt: "2026-12-22T05:00:00.000Z",
    });
    expect(other.getInitialBoundary("2026-12-22T06:00:00.000Z")).toBe("2026-12-22T05:00:00.000Z");
    expect(
      (
        engine.db
          .prepare(
            "SELECT COUNT(*) AS count FROM evidence_history_starts WHERE library_id = 'lib-B'",
          )
          .get() as { count: number }
      ).count,
    ).toBe(0);
  });

  it("历史起点仅在八表为空时记一行；已有观察零插入", () => {
    const { engine } = makeEngine();
    const writer = createEvidenceWriter({ collab: engine, libraryId: "lib-A" });
    expect(writer.recordHistoryStartIfEmpty("restore", "2026-12-22T00:00:00.000Z")).toBe(true);
    expect(writer.recordHistoryStartIfEmpty("restore", "2026-12-22T00:01:00.000Z")).toBe(false);
    expect(
      (
        engine.db
          .prepare(
            "SELECT COUNT(*) AS count FROM evidence_history_starts WHERE library_id = 'lib-A'",
          )
          .get() as { count: number }
      ).count,
    ).toBe(1);

    writer.recordObservation({
      documentId: "doc-1",
      relativePath: "notes/doc-1.md",
      contentHash: "hash-1",
      batchId: EVIDENCE_INITIAL_BATCH_ID,
      initialBatch: true,
      fragments: [],
      observedAt: "2026-12-22T00:02:00.000Z",
    });
    // 已有观察：恢复新包场景下不得再插入历史起点
    const other = createEvidenceWriter({ collab: engine, libraryId: "lib-B" });
    other.recordObservation({
      documentId: "doc-1",
      relativePath: "notes/doc-1.md",
      contentHash: "hash-1",
      batchId: "scan-x",
      initialBatch: false,
      fragments: [],
      observedAt: "2026-12-22T00:02:00.000Z",
    });
    expect(other.recordHistoryStartIfEmpty("restore", "2026-12-22T00:03:00.000Z")).toBe(false);
    expect(
      (
        engine.db
          .prepare(
            "SELECT COUNT(*) AS count FROM evidence_history_starts WHERE library_id = 'lib-B'",
          )
          .get() as { count: number }
      ).count,
    ).toBe(0);
    expect(crypto.randomUUID()).not.toBe("");
  });

  it("同身份移位只更新定位，不新增观察行", () => {
    const { engine } = makeEngine();
    const writer = createEvidenceWriter({ collab: engine, libraryId: "lib-A" });
    writer.recordObservation({
      documentId: "doc-1",
      relativePath: "notes/old.md",
      contentHash: "hash-1",
      batchId: EVIDENCE_INITIAL_BATCH_ID,
      initialBatch: true,
      fragments: [],
      observedAt: "2026-12-22T00:00:00.000Z",
    });
    writer.updateObservationLocation("doc-1", "notes/new.md");
    expect(
      (
        engine.db
          .prepare("SELECT COUNT(*) AS count FROM source_versions WHERE library_id = 'lib-A'")
          .get() as { count: number }
      ).count,
    ).toBe(1);
    expect(writer.getLatestObservation("doc-1")?.relative_path).toBe("notes/new.md");
  });

  it("回调失败记录只含固定描述与安全错误码；store 已关时静默放弃且不落日志文件（ADR-119）", () => {
    const { realDir } = makeEngine();
    const appended: Array<{ status: string; summary: string }> = [];
    // 正常通道：只记固定描述 + 安全错误码，不含原始异常消息（可能含路径与正文）
    recordScanCallbackFailure({
      store: {
        appendSyncLog: (entry) => {
          appended.push(entry);
          return { id: 1, ...entry };
        },
      },
      trigger: "watcher",
      startedAt: "2026-12-22T00:00:00.000Z",
      callbackName: "evidence-capture",
      code: "EVIDENCE_CAPTURE_PARTIAL",
    });
    expect(appended).toHaveLength(1);
    expect(appended[0]?.status).toBe("error");
    expect(appended[0]?.summary).toContain("evidence-capture");
    expect(appended[0]?.summary).toContain("EVIDENCE_CAPTURE_PARTIAL");

    // store 已关（切库后旧运行态挂起回调释放）：appendSyncLog 写不进即静默放弃，
    // 不引入日志文件、不影响其他回调与库
    expect(() =>
      recordScanCallbackFailure({
        store: {
          appendSyncLog: () => {
            throw new Error("store closed");
          },
        },
        trigger: "watcher",
        startedAt: "2026-12-22T00:00:00.000Z",
        callbackName: "evidence-capture",
        code: "EVIDENCE_RUNTIME_CLOSED",
      }),
    ).not.toThrow();
    expect(fs.existsSync(path.join(realDir, ".cheeses", "scan-callback-errors.log"))).toBe(false);
  });
});
