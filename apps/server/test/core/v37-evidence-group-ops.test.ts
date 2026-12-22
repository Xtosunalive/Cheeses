import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import {
  type EvidenceGroupCompletion,
  createEvidenceGroupStore,
} from "../../src/core/collab-evidence-group-ops.js";
import { createEvidenceWriter } from "../../src/core/collab-evidence-ops.js";
import { CollabSqliteEngine } from "../../src/core/collab-sqlite-ops.js";

/**
 * v3.7 W3 候选证据组写入层单元回归（ADR-120 / UI-R9-02）：
 * - 组 + 成员 + 完成水位同一事务提交，任一成员伪造整体回滚（组与水位都不留）；
 * - needs_review / analyzed 指纹四条件齐备才能写入（DDL CHECK 同口径防御复检）；
 * - 完成水位按 (集合哈希, 输出版本) 独立幂等；合法无组只记完成；
 * - 最新观察片段列表供召回映射，绑定库 ID 隔离。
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

function makeEngine(): CollabSqliteEngine {
  const vault = createTempVault("cheeses-evidence-groups-");
  tmpDirs.push(vault.dir);
  const engine = CollabSqliteEngine.open(vault.realDir);
  engines.push(engine);
  return engine;
}

/** 预置一条片段（与观察行 FK 对齐），返回真实 evidence_id。 */
function seedRecord(
  engine: CollabSqliteEngine,
  libraryId: string,
  documentId: string,
  contentHash = `hash-${documentId}`,
): string {
  const writer = createEvidenceWriter({ collab: engine, libraryId });
  const { sourceSequence } = writer.recordObservation({
    documentId,
    relativePath: `notes/${documentId}.md`,
    contentHash,
    batchId: "initial",
    initialBatch: true,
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
    .get(libraryId, documentId, sourceSequence) as { evidence_id: string };
  return row.evidence_id;
}

function makeGroup(
  memberIds: string[],
  overrides?: Partial<EvidenceGroupCompletion>,
): EvidenceGroupCompletion {
  return {
    topic: "排练厅出票",
    target_evidence_id: memberIds[0] ?? "",
    rationale: "同一事实的多处记录",
    member_evidence_ids: memberIds,
    model_id: "fp-1",
    prompt_ver: "pv-1",
    ...overrides,
  };
}

describe("core/collab-evidence-group-ops（候选组事务写入层）", () => {
  it("组+成员+水位同事务写入：needs_review、analyzed 指纹齐备、成员行落库", () => {
    const engine = makeEngine();
    const store = createEvidenceGroupStore({ collab: engine, libraryId: "lib-a" });
    const e1 = seedRecord(engine, "lib-a", "d1");
    const e2 = seedRecord(engine, "lib-a", "d2");

    const groupIds = store.recordGroupCompletions(
      [makeGroup([e1, e2])],
      "set-hash-1",
      "out-ver-1",
      "2026-12-22T01:00:00.000Z",
    );
    expect(groupIds).toHaveLength(1);

    const group = engine.db
      .prepare("SELECT * FROM evidence_groups WHERE group_id = ? AND library_id = 'lib-a'")
      .get(groupIds[0]) as {
      status: string;
      status_reason: string;
      analysis_status: string;
      model_id: string;
      prompt_ver: string;
      input_set_hash: string;
      output_ver: string;
      target_ref: string;
    };
    expect(group.status).toBe("needs_review");
    expect(group.analysis_status).toBe("analyzed");
    expect(group.input_set_hash).toBe("set-hash-1");
    expect(group.output_ver).toBe("out-ver-1");
    expect(group.target_ref).toBe(e1);
    expect(group.status_reason.length).toBeGreaterThan(0);

    const members = engine.db
      .prepare(
        "SELECT evidence_id FROM evidence_group_members WHERE group_id = ? AND library_id = 'lib-a' ORDER BY evidence_id",
      )
      .all(groupIds[0]) as Array<{ evidence_id: string }>;
    expect(members.map((m) => m.evidence_id).sort()).toEqual([e1, e2].sort());
    expect(store.hasCompletionWatermark("set-hash-1", "out-ver-1")).toBe(true);
  });

  it("任一成员伪造整体回滚：先写组不残留、水位不写", () => {
    const engine = makeEngine();
    const store = createEvidenceGroupStore({ collab: engine, libraryId: "lib-a" });
    const e1 = seedRecord(engine, "lib-a", "d1");
    const e2 = seedRecord(engine, "lib-a", "d2");

    expect(() =>
      store.recordGroupCompletions(
        [makeGroup([e1, e2]), makeGroup([e1, "eg_forged"])],
        "set-hash-2",
        "out-ver-2",
        "2026-12-22T01:00:00.000Z",
      ),
    ).toThrow();
    expect(
      (
        engine.db
          .prepare("SELECT COUNT(*) AS c FROM evidence_groups WHERE library_id = 'lib-a'")
          .get() as { c: number }
      ).c,
    ).toBe(0);
    expect(
      (engine.db.prepare("SELECT COUNT(*) AS c FROM evidence_group_members").get() as { c: number })
        .c,
    ).toBe(0);
    expect(store.hasCompletionWatermark("set-hash-2", "out-ver-2")).toBe(false);
  });

  it("缺集合哈希或输出版本直接拒绝（完成四条件缺一不可）", () => {
    const engine = makeEngine();
    const store = createEvidenceGroupStore({ collab: engine, libraryId: "lib-a" });
    const e1 = seedRecord(engine, "lib-a", "d1");
    const e2 = seedRecord(engine, "lib-a", "d2");
    expect(() => store.recordGroupCompletions([makeGroup([e1, e2])], "", "v", "now")).toThrow();
    expect(() => store.recordGroupCompletions([makeGroup([e1, e2])], "h", "", "now")).toThrow();
    expect(() => store.recordCompletionOnly("", "v", "now")).toThrow();
  });

  it("合法无组只记完成水位且幂等", () => {
    const engine = makeEngine();
    const store = createEvidenceGroupStore({ collab: engine, libraryId: "lib-a" });
    store.recordCompletionOnly("set-hash-3", "out-ver-3", "2026-12-22T01:00:00.000Z");
    store.recordCompletionOnly("set-hash-3", "out-ver-3", "2026-12-22T02:00:00.000Z");
    expect(store.hasCompletionWatermark("set-hash-3", "out-ver-3")).toBe(true);
    expect(
      (
        engine.db
          .prepare("SELECT COUNT(*) AS c FROM evidence_watermarks WHERE library_id = 'lib-a'")
          .get() as { c: number }
      ).c,
    ).toBe(1);
    expect(store.hasCompletionWatermark("set-hash-3", "other-ver")).toBe(false);
  });

  it("listLatestEvidenceRecords 只返回最新观察片段并带定位；库 ID 隔离", () => {
    const engine = makeEngine();
    const store = createEvidenceGroupStore({ collab: engine, libraryId: "lib-a" });
    const e1 = seedRecord(engine, "lib-a", "d1", "hash-v1");
    // 同文档新观察（第二版），旧片段不得再出现在最新列表。
    seedRecord(engine, "lib-a", "d1", "hash-v2");
    const otherLib = seedRecord(engine, "lib-b", "d9");

    const rows = store.listLatestEvidenceRecords();
    expect(rows).toHaveLength(1);
    const latest = rows[0]!;
    expect(latest.evidence_id).not.toBe(e1);
    expect(latest.relative_path).toBe("notes/d1.md");
    expect(latest.content_hash).toBe("hash-v2");
    expect(store.getEvidenceRecordById(otherLib)).toBeNull();
  });

  it("运行态关闭后晚到写入拒绝", () => {
    const engine = makeEngine();
    const store = createEvidenceGroupStore({ collab: engine, libraryId: "lib-a" });
    engine.close();
    expect(() => store.hasCompletionWatermark("h", "v")).toThrow();
    expect(() => store.recordCompletionOnly("h", "v", "now")).toThrow();
  });
});
