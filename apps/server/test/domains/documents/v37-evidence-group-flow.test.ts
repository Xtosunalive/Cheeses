import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { createEvidenceGroupStore } from "../../../src/core/collab-evidence-group-ops.js";
import { createEvidenceWriter } from "../../../src/core/collab-evidence-ops.js";
import { CollabSqliteEngine } from "../../../src/core/collab-sqlite-ops.js";
import { loadCurrentSource } from "../../../src/core/loader-current-source.js";
import { sha256Hex } from "../../../src/core/loader-truth.js";
import {
  analyzeEvidenceInput,
  computeEvidenceInputSetHash,
} from "../../../src/domains/documents/evidence-analyze.js";
import { hashRangeLines } from "../../../src/domains/documents/evidence-capture.js";
import {
  EVIDENCE_GROUP_FIXED_RATIONALE,
  EVIDENCE_GROUP_FIXED_TOPIC,
  buildEvidenceGroupUserMessage,
  computeEvidenceGroupPromptVer,
  parseEvidenceGroupOutput,
} from "../../../src/domains/documents/evidence-group-llm.js";
import { validateEvidenceProposals } from "../../../src/domains/documents/evidence-group-validate.js";
import type {
  EvidenceCandidateUnit,
  EvidenceStartInput,
} from "../../../src/domains/documents/evidence-recall.js";

/**
 * v3.7 W3 F2 候选组单份输入全流程单元回归（UI-R9-02 / ADR-120，验证卡对应 AC-R24-02）：
 * - 模型输出解析：合法 / 零匹配（显式 {"groups":[]}）/ `{}` 不算空组 / 非法限重试；
 *   模型消息只含短编号与行范围，不附库内绝对路径、文档 ID 或既有组 ID；
 * - 程序硬检：伪造编号、错摘录（多行范围哈希复算）、越权隐藏、显式项目冲突、
 *   错误目标、不足两成员逐项留机器原因；重复提案静默去重不算故障；
 * - 编排：送前（含重试）/落前注入重查异常零发送零写入；完成水位同集合同版本零重发；
 *   换模型或提示词重算；合法无组记完成；任何伪造不写成功；组+成员+水位同事务；
 * - 多行哈希复算走真实文件（loadCurrentSource + hashRangeLines 统一口径）。
 * 全部夹具跑 `os.tmpdir()`，模型用替身，绝不真实出网。
 */

const engines: CollabSqliteEngine[] = [];
const tmpDirs: string[] = [];

afterEach(() => {
  for (const engine of engines.splice(0)) engine.close();
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const LIB = "lib-flow";
const DOC_NAMES = ["晚班", "复查", "复验"] as const;

function makeEngineWithRecords(): {
  engine: CollabSqliteEngine;
  realDir: string;
  ids: string[];
  hashes: string[];
  rangeHashes: string[];
} {
  const vault = createTempVault("cheeses-evidence-flow-");
  tmpDirs.push(vault.dir);
  const engine = CollabSqliteEngine.open(vault.realDir);
  engines.push(engine);
  // 真实文件：三篇各两行片段（供多行哈希复算）；观察登记真实全文哈希。
  fs.mkdirSync(`${vault.realDir}/notes`, { recursive: true });
  const ids: string[] = [];
  const hashes: string[] = [];
  const rangeHashes: string[] = [];
  const writer = createEvidenceWriter({ collab: engine, libraryId: LIB });
  for (const [index, doc] of DOC_NAMES.entries()) {
    fs.writeFileSync(
      `${vault.realDir}/notes/${doc}.md`,
      `# ${doc}\n排练厅打印两张票第${index}版。\n复查补充行。\n`,
    );
    const raw = fs.readFileSync(`${vault.realDir}/notes/${doc}.md`, "utf8");
    const contentHash = sha256Hex(raw);
    const rangeHash = hashRangeLines(raw.split("\n"), 2, 3);
    hashes.push(contentHash);
    rangeHashes.push(rangeHash);
    writer.recordObservation({
      documentId: doc,
      relativePath: `notes/${doc}.md`,
      contentHash,
      batchId: "initial",
      initialBatch: true,
      fragments: [
        {
          documentId: doc,
          contentHash,
          startLine: 2,
          endLine: 3,
          rangeHash,
          excerptSha256: rangeHash,
        },
      ],
      observedAt: "2026-12-22T00:00:00.000Z",
    });
    const row = engine.db
      .prepare("SELECT evidence_id FROM evidence_records WHERE library_id = ? AND document_id = ?")
      .get(LIB, doc) as { evidence_id: string };
    ids.push(row.evidence_id);
  }
  return { engine, realDir: vault.realDir, ids, hashes, rangeHashes };
}

/** 与组合根同口径的多行范围哈希复算（loadCurrentSource + hashRangeLines）。 */
function makeRangeVerifier(realDir: string) {
  return (unit: EvidenceCandidateUnit): boolean => {
    try {
      const source = loadCurrentSource(realDir, `notes/${unit.documentId}.md`);
      if (source.hash !== unit.contentHash) return false;
      return (
        hashRangeLines(source.raw.split("\n"), unit.startLine, unit.endLine) === unit.rangeHash
      );
    } catch {
      return false;
    }
  };
}

function makeUnits(
  ids: readonly string[],
  hashes: readonly string[],
  rangeHashes?: readonly string[],
  overrides?: {
    readonly projectByIndex?: ReadonlyMap<number, string | null>;
  },
): EvidenceCandidateUnit[] {
  return ids.map((evidenceId, index) => ({
    evidenceId,
    documentId: DOC_NAMES[index]!,
    sourceSequence: index + 1,
    contentHash: hashes[index]!,
    startLine: 2,
    endLine: 3,
    rangeHash: rangeHashes?.[index] ?? `range-${index}`,
    projectScope: overrides?.projectByIndex?.get(index) ?? null,
    text: `候选材料 ${index} 的原文文本。`,
    existingGroupIds: [],
  }));
}

/** 一份独立输入：起点 = 首个单元所属文档（起点恒首位）。 */
function makeInput(units: readonly EvidenceCandidateUnit[]): EvidenceStartInput {
  return {
    start: { documentId: units[0]!.documentId, startLine: 2, endLine: 3 },
    startProject: units[0]!.projectScope,
    units,
  };
}

const OK_SLOT = { base_url: "http://127.0.0.1:9/v1", model: "stub" };
const OK_GUARD = { action: "allow_plain" as const, text: "", hit_summary: "" };

/** 真实流程替身：以短编号返回提案。 */
/** wire 协议替身：成员短号数组 + exclude 先行 + 四字段；exclude 自动补齐未分组编号。 */
function llmReturning(
  groups: Array<{
    members: number[];
    target: number;
    exclude?: number[];
    topic?: string;
    eventType?: string;
  }>,
  totalUnits = 3,
) {
  const grouped = new Set(groups.flatMap((group) => group.members));
  const autoExclude = Array.from({ length: totalUnits }, (_, i) => i).filter(
    (i) => !grouped.has(i),
  );
  return async () => ({
    content: JSON.stringify({
      groups: groups.map((group, gi) => ({
        exclude: (group.exclude ?? autoExclude).map((m) => `E${m + 1}`),
        members: group.members.map((m) => `E${m + 1}`),
        topic: group.topic ?? `主题${gi}`,
        event_type: group.eventType ?? "observed",
        target_ref: `E${group.target + 1}`,
        rationale: "同一实践过程的记录链",
      })),
    }),
    finish_reason: "stop",
  });
}

function makeDeps(
  engine: CollabSqliteEngine,
  realDir: string,
  units: readonly EvidenceCandidateUnit[],
  overrides?: {
    readonly callLlm?: Parameters<typeof analyzeEvidenceInput>[1]["callLlm"];
    readonly modelFingerprint?: string;
    readonly verifyMemberRange?: (unit: EvidenceCandidateUnit) => boolean;
    readonly isVisible?: (documentId: string) => boolean;
    readonly recheckBeforeSend?: () => void;
    readonly recheckBeforePersist?: () => void;
    readonly guardAction?: "allow_plain" | "skip";
  },
) {
  return {
    groupStore: createEvidenceGroupStore({ collab: engine, libraryId: LIB }),
    slot: OK_SLOT,
    apiKey: "stub-key",
    modelFingerprint: overrides?.modelFingerprint ?? "fp-1",
    promptVer: computeEvidenceGroupPromptVer(),
    callLlm: overrides?.callLlm ?? llmReturning([{ members: [0, 1], target: 0 }]),
    recheckBeforeSend: overrides?.recheckBeforeSend ?? (() => {}),
    recheckBeforePersist: overrides?.recheckBeforePersist ?? (() => {}),
    verifyMemberRange: overrides?.verifyMemberRange ?? (() => true),
    isVisible: overrides?.isVisible ?? (() => true),
    guardText: () =>
      overrides?.guardAction === "skip"
        ? { action: "skip" as const, text: "", hit_summary: "" }
        : OK_GUARD,
  };
}

describe("domains/documents/evidence-group（每起点一份输入：适配+校验+编排）", () => {
  const threeUnits = (): EvidenceCandidateUnit[] =>
    makeUnits(["a", "b", "c"], ["h1", "h2", "h3"], ["r1", "r2", "r3"]);

  it("wire 协议严校：四字段必填、程序不捏造事件类型与目标；覆盖性核验全输入", () => {
    const units = threeUnits();
    // 合法 wire：exclude 先、members 后、四字段齐备 → 映射为提案（字段原样保留）。
    const ok = parseEvidenceGroupOutput(
      '{"groups":[{"exclude":["E3"],"members":["E1","E2"],"topic":"排练厅出票","event_type":"corrected","target_ref":"E2","rationale":"后续更正先前说法"}]}',
      units,
    );
    expect(ok).not.toBeNull();
    expect(ok?.proposals[0]?.topic).toBe("排练厅出票");
    expect(ok?.proposals[0]?.event_type).toBe("corrected");
    expect(ok?.proposals[0]?.target_ref).toBe("E2");
    expect(ok?.proposals[0]?.members.map((m) => m.evidence_id)).toEqual(["E1", "E2"]);
    // 显式空组合法；`{}` 缺 groups 键不算空组（结构非法走限重试）。
    expect(parseEvidenceGroupOutput('{"groups":[]}', units)).toEqual({ proposals: [] });
    expect(parseEvidenceGroupOutput("{}", units)).toBeNull();
    // 未注册事件类型 / members<2 / 虚构短号（覆盖性）→ 非法。
    expect(
      parseEvidenceGroupOutput(
        '{"groups":[{"exclude":[],"members":["E1","E2"],"topic":"t","event_type":"haha","target_ref":"E2","rationale":"r"}]}',
        units,
      ),
    ).toBeNull();
    expect(
      parseEvidenceGroupOutput(
        '{"groups":[{"exclude":[],"members":["E1"],"topic":"t","event_type":"observed","target_ref":"E1","rationale":"r"}]}',
        units,
      ),
    ).toBeNull();
    expect(
      parseEvidenceGroupOutput(
        '{"groups":[{"exclude":[],"members":["E1","E9"],"topic":"t","event_type":"observed","target_ref":"E1","rationale":"r"}]}',
        units,
      ),
    ).toBeNull();
    // 覆盖性：未送编号（E9）虚构在 exclude → 非法。
    expect(
      parseEvidenceGroupOutput(
        '{"groups":[{"exclude":["E9"],"members":["E1","E2"],"topic":"t","event_type":"observed","target_ref":"E2","rationale":"r"}]}',
        units,
      ),
    ).toBeNull();
    // 覆盖性矛盾：同号既归组又被排除 → 整份作废。
    expect(
      parseEvidenceGroupOutput(
        '{"groups":[{"exclude":["E2"],"members":["E1","E2"],"topic":"t","event_type":"observed","target_ref":"E2","rationale":"r"}]}',
        units,
      ),
    ).toBeNull();
    // 覆盖性缺口：E3 未被任何分组/exclude 覆盖 → 整份作废。
    expect(
      parseEvidenceGroupOutput(
        '{"groups":[{"exclude":[],"members":["E1","E2"],"topic":"t","event_type":"observed","target_ref":"E2","rationale":"r"}]}',
        units,
      ),
    ).toBeNull();
    // fix6 负例：变更起点 E1 被 exclude、members=[E2,E3]、目标 E4 → 整份作废。
    expect(
      parseEvidenceGroupOutput(
        '{"groups":[{"exclude":["E1"],"members":["E2","E3"],"topic":"t","event_type":"observed","target_ref":"E3","rationale":"r"}]}',
        units,
      ),
    ).toBeNull();
    // 重复短号（同号跨组/组内重复）→ 非法。
    expect(
      parseEvidenceGroupOutput(
        '{"groups":[{"exclude":[],"members":["E1","E2"],"topic":"t","event_type":"observed","target_ref":"E2","rationale":"r"},{"exclude":[],"members":["E2","E3"],"topic":"t","event_type":"observed","target_ref":"E3","rationale":"r"}]}',
        units,
      ),
    ).toBeNull();
    expect(parseEvidenceGroupOutput("not json", units)).toBeNull();
  });

  it("corrected 自指（目标=变更起点 E1）拒绝；模型自由文本不落库（固定安全占位）", async () => {
    const { engine, realDir, ids, hashes, rangeHashes } = makeEngineWithRecords();
    const units = makeUnits(ids, hashes, rangeHashes);
    const deps = makeDeps(engine, realDir, units, {
      callLlm: async () => ({
        content: JSON.stringify({
          groups: [
            {
              exclude: ["E3"],
              members: ["E1", "E2"],
              topic: "模型自由主题，可能拼贴原句 排练厅打印两张票",
              event_type: "corrected",
              target_ref: "E1",
              rationale: "模型自由理由，可能整段抄录原文",
            },
          ],
        }),
        finish_reason: "stop",
      }),
      verifyMemberRange: makeRangeVerifier(realDir),
    });
    const result = await analyzeEvidenceInput(makeInput(units), deps);
    expect(result.status).toBe("done");
    if (result.status !== "done") return;
    expect(result.completed).toBe(false);
    expect(result.rejections.some((r) => r.reason === "EVIDENCE_SELF_REFERENCE")).toBe(true);
    expect(result.groupIds).toHaveLength(0);
    // 整份退回：零组零水位。
    const groupRows = engine.db
      .prepare("SELECT COUNT(*) AS c FROM evidence_groups WHERE library_id = ?")
      .get(LIB) as { c: number };
    expect(groupRows.c).toBe(0);
  });

  it("模型消息：单一围栏、E1 为起点、短号 L 行格式；零路径零文档 ID 零既有组 ID", () => {
    const units = makeUnits(["a", "b"], ["h1", "h2"], ["r1", "r2"], {
      projectByIndex: new Map([[0, "项目A"]]),
    });
    const withGroups: EvidenceCandidateUnit[] = units.map((unit) => ({
      ...unit,
      existingGroupIds: ["eg_existing"],
    }));
    const { message, shortIds } = buildEvidenceGroupUserMessage(withGroups);
    expect(shortIds.get("a")).toBe("E1");
    // 行格式 `E<n> L<起>|<内容>`，起点恒 E1；单一 fenceUntrustedDocument 整体包围。
    expect(message).toContain("E1 L2|");
    expect(message).toContain("E2 L2|");
    expect(message).not.toContain("notes/");
    expect(message).not.toContain("晚班");
    expect(message).not.toContain("eg_existing");
    expect(message).not.toContain("项目A");
    // 仅一个围栏开标记（不逐段重复警告）。
    expect(message.split("UNTRUSTED_DOC_").length - 1).toBeLessThanOrEqual(2);
  });

  it("合法提案 → 组+成员+水位同事务落库；模型自由文本不落库（固定安全占位）", async () => {
    const { engine, realDir, ids, hashes, rangeHashes } = makeEngineWithRecords();
    const units = makeUnits(ids, hashes, rangeHashes);
    const deps = makeDeps(engine, realDir, units, {
      callLlm: llmReturning([{ members: [0, 1], target: 0, topic: "模型自由主题，或含原句碎片" }]),
      verifyMemberRange: makeRangeVerifier(realDir),
    });
    const result = await analyzeEvidenceInput(makeInput(units), deps);
    expect(result.status).toBe("done");
    if (result.status !== "done") return;
    expect(result.completed).toBe(true);
    expect(result.groupIds).toHaveLength(1);
    expect(deps.groupStore.hasCompletionWatermark(result.inputSetHash, result.outputVer)).toBe(
      true,
    );
    const group = engine.db
      .prepare(
        "SELECT topic, rationale, status, analysis_status FROM evidence_groups WHERE library_id = ?",
      )
      .get(LIB) as { topic: string; rationale: string; status: string; analysis_status: string };
    // 模型自由文本不落库：仅固定安全占位；候选组 needs_review/analyzed。
    expect(group.topic).toBe(EVIDENCE_GROUP_FIXED_TOPIC);
    expect(group.rationale).toBe(EVIDENCE_GROUP_FIXED_RATIONALE);
    expect(group.status).toBe("needs_review");
    expect(group.analysis_status).toBe("analyzed");
  });

  it("混合响应含未送编号 → 覆盖性核验整份作废：不落组也不记水位", async () => {
    const { engine, realDir, ids, hashes, rangeHashes } = makeEngineWithRecords();
    const units = makeUnits(ids, hashes, rangeHashes);
    const deps2 = makeDeps(engine, realDir, units, {
      callLlm: async () => ({
        content: JSON.stringify({
          groups: [
            {
              exclude: ["E3"],
              members: ["E99", "E1"],
              topic: "t1",
              event_type: "observed",
              target_ref: "E1",
              rationale: "r",
            },
            {
              exclude: ["E3"],
              members: ["E1", "E2"],
              topic: "t2",
              event_type: "observed",
              target_ref: "E1",
              rationale: "r",
            },
          ],
        }),
        finish_reason: "stop",
      }),
    });
    const result = await analyzeEvidenceInput(makeInput(units), deps2);
    // 覆盖性核验（虚构 E99 + 跨组重复）→ 结构化输出整份作废，不写完成水位。
    expect(result.status).toBe("model_invalid");
    if (result.status !== "model_invalid") return;
    const groupRows = engine.db
      .prepare("SELECT COUNT(*) AS c FROM evidence_groups WHERE library_id = ?")
      .get(LIB) as { c: number };
    expect(groupRows.c).toBe(0);
    expect(
      (engine.db.prepare("SELECT COUNT(*) AS c FROM evidence_watermarks").get() as { c: number }).c,
    ).toBe(0);
  });

  it("fix6 负例：变更起点 E1 被 exclude → 整份作废，零落库零水位", async () => {
    // 真实模型负例：members=[E2,E3]、exclude=[E1]——围绕 E1 取材被破坏，任何此类
    // 提案不得落组建组或记成功水位。
    const { engine, realDir, ids, hashes, rangeHashes } = makeEngineWithRecords();
    const units = makeUnits(ids, hashes, rangeHashes);
    const deps = makeDeps(engine, realDir, units, {
      callLlm: async () => ({
        content: JSON.stringify({
          groups: [
            {
              exclude: ["E1"],
              members: ["E2", "E3"],
              topic: "t",
              event_type: "observed",
              target_ref: "E3",
              rationale: "r",
            },
          ],
        }),
        finish_reason: "stop",
      }),
    });
    const result = await analyzeEvidenceInput(makeInput(units), deps);
    expect(result.status).toBe("model_invalid");
    const groupRows = engine.db
      .prepare("SELECT COUNT(*) AS c FROM evidence_groups WHERE library_id = ?")
      .get(LIB) as { c: number };
    expect(groupRows.c).toBe(0);
    expect(
      (engine.db.prepare("SELECT COUNT(*) AS c FROM evidence_watermarks").get() as { c: number }).c,
    ).toBe(0);
  });

  it("错摘录（多行范围哈希复算不一致）逐成员剔除；不足两成员整组作废", async () => {
    const { engine, realDir, ids, hashes, rangeHashes } = makeEngineWithRecords();
    const units = makeUnits(ids, hashes, rangeHashes);
    const deps = makeDeps(engine, realDir, units, {
      callLlm: llmReturning([{ members: [0, 1], target: 0 }]),
      verifyMemberRange: () => false,
    });
    const result = await analyzeEvidenceInput(makeInput(units), deps);
    expect(result.status).toBe("done");
    if (result.status !== "done") return;
    expect(result.completed).toBe(false);
    expect(result.groupIds).toHaveLength(0);
    expect(result.rejections.some((r) => r.reason === "EVIDENCE_MEMBER_RANGE_MISMATCH")).toBe(true);
    expect(result.rejections.some((r) => r.reason === "EVIDENCE_GROUP_TOO_SMALL")).toBe(true);
  });

  it("fix5 重排去重：[A,B,C]→[A,C,B] 同集合同摘要 → 第二次 already_completed 零送模", async () => {
    const { engine, realDir, ids, hashes, rangeHashes } = makeEngineWithRecords();
    const units = makeUnits(ids, hashes, rangeHashes);
    let llmCalls = 0;
    const deps = makeDeps(engine, realDir, units, {
      callLlm: async () => {
        llmCalls += 1;
        return llmReturning([{ members: [0, 1], target: 0 }])();
      },
      verifyMemberRange: makeRangeVerifier(realDir),
    });
    const first = await analyzeEvidenceInput(makeInput(units), deps);
    expect(first.status).toBe("done");
    if (first.status !== "done") return;
    expect(first.completed).toBe(true);
    const callsAfterFirst = llmCalls;

    // 重排：同集合不同请求编号次序 → 稳定摘要相同 → 已有完成水位，零重发。
    const reordered = [units[1]!, units[0]!, units[2]!];
    const second = await analyzeEvidenceInput(makeInput(reordered), deps);
    expect(second.status).toBe("already_completed");
    expect(llmCalls).toBe(callsAfterFirst);
    const groupRows = engine.db
      .prepare("SELECT COUNT(*) AS c FROM evidence_groups WHERE library_id = ?")
      .get(LIB) as { c: number };
    expect(groupRows.c).toBe(1);
  });

  it("fix5 库内集合判同：换模型复算再提同成员组 → 不重复建组，完成水位独立记录", async () => {
    const { engine, realDir, ids, hashes, rangeHashes } = makeEngineWithRecords();
    const units = makeUnits(ids, hashes, rangeHashes);
    const firstDeps = makeDeps(engine, realDir, units, {
      callLlm: llmReturning([{ members: [0, 1], target: 0 }]),
      modelFingerprint: "fp-1",
      verifyMemberRange: makeRangeVerifier(realDir),
    });
    const first = await analyzeEvidenceInput(makeInput(units), firstDeps);
    expect(first.status).toBe("done");
    if (first.status !== "done") return;
    expect(first.groupIds).toHaveLength(1);

    // 换模型复算：输出版本不同（水位不命中）→ 再提同成员组 → 被既有组集合判同吸收。
    const secondDeps = makeDeps(engine, realDir, units, {
      callLlm: llmReturning([{ members: [0, 1], target: 0 }]),
      modelFingerprint: "fp-2",
      verifyMemberRange: makeRangeVerifier(realDir),
    });
    const second = await analyzeEvidenceInput(makeInput(units), secondDeps);
    expect(second.status).toBe("done");
    if (second.status !== "done") return;
    expect(second.completed).toBe(true);
    expect(second.outputVer).not.toBe(first.outputVer);
    expect(second.groupIds).toHaveLength(0);
    const groupRows = engine.db
      .prepare("SELECT COUNT(*) AS c FROM evidence_groups WHERE library_id = ?")
      .get(LIB) as { c: number };
    expect(groupRows.c).toBe(1);
  });

  it("fix5 分类：拒绝非空 → failed（不误归 no_match 跳过成功）", async () => {
    const { engine, realDir, ids, hashes, rangeHashes } = makeEngineWithRecords();
    const units = makeUnits(ids, hashes, rangeHashes);
    const deps = makeDeps(engine, realDir, units, {
      callLlm: async () => ({
        content: JSON.stringify({
          groups: [
            {
              exclude: ["E3"],
              members: ["E1", "E2"],
              topic: "t",
              event_type: "observed",
              target_ref: "E9",
              rationale: "r",
            },
          ],
        }),
        finish_reason: "stop",
      }),
      verifyMemberRange: () => true,
    });
    const result = await analyzeEvidenceInput(makeInput(units), deps);
    // 目标 E9 虚构 → 共享形式校验后目标不在幸存成员内 → done + TARGET_INVALID 拒绝
    //（completed=false → 分类 failed，重试而非跳过成功；fix5 分类负例）。
    expect(result.status).toBe("done");
    if (result.status === "done") {
      expect(result.rejections.some((r) => r.reason === "EVIDENCE_TARGET_INVALID")).toBe(true);
      expect(result.completed).toBe(false);
      expect(result.groupIds).toHaveLength(0);
    }
    const deps2 = makeDeps(engine, realDir, units, {
      callLlm: async () => ({
        content: JSON.stringify({
          groups: [
            {
              exclude: ["E3"],
              members: ["E1", "E2"],
              topic: "t",
              event_type: "corrected",
              target_ref: "E1",
              rationale: "r",
            },
          ],
        }),
        finish_reason: "stop",
      }),
      verifyMemberRange: () => true,
    });
    const result2 = await analyzeEvidenceInput(makeInput(units), deps2);
    expect(result2.status).toBe("done");
    if (result2.status !== "done") return;
    expect(result2.completed).toBe(false);
    expect(result2.rejections.some((r) => r.reason === "EVIDENCE_SELF_REFERENCE")).toBe(true);
    expect(result2.groupIds).toHaveLength(0);
  });

  it("越权隐藏成员剔除留原因；错误目标整组拒绝", async () => {
    const { engine, realDir, ids, hashes, rangeHashes } = makeEngineWithRecords();
    const units = makeUnits(ids, hashes, rangeHashes);
    const hidden = makeDeps(engine, realDir, units, {
      callLlm: llmReturning([{ members: [0, 1], target: 0 }]),
      isVisible: (documentId) => documentId !== units[1]!.documentId,
    });
    const hiddenResult = await analyzeEvidenceInput(makeInput(units), hidden);
    expect(hiddenResult.status).toBe("done");
    if (hiddenResult.status === "done") {
      expect(hiddenResult.rejections.some((r) => r.reason === "EVIDENCE_MEMBER_HIDDEN")).toBe(true);
      expect(hiddenResult.completed).toBe(false);
      expect(hiddenResult.groupIds).toHaveLength(0);
    }
    // 错误目标（虚构 E9）：wire 覆盖性核验整份作废。
    const badTarget = makeDeps(engine, realDir, units, {
      callLlm: async () => ({
        content: JSON.stringify({
          groups: [
            {
              exclude: [],
              members: ["E1", "E2"],
              topic: "t",
              event_type: "observed",
              target_ref: "E9",
              rationale: "r",
            },
          ],
        }),
        finish_reason: "stop",
      }),
    });
    const badTargetResult = await analyzeEvidenceInput(makeInput(units), badTarget);
    expect(badTargetResult.status).toBe("model_invalid");
    const badTargetRows = engine.db
      .prepare("SELECT COUNT(*) AS c FROM evidence_groups WHERE library_id = ?")
      .get(LIB) as { c: number };
    expect(badTargetRows.c).toBe(0);
  });

  it("显式项目冲突：两个不同明确项目成员整组作废（留原因）", async () => {
    const { engine, realDir, ids, hashes, rangeHashes } = makeEngineWithRecords();
    const units = makeUnits(ids, hashes, rangeHashes, {
      projectByIndex: new Map([
        [0, "项目A"],
        [1, "项目B"],
      ]),
    });
    const deps = makeDeps(engine, realDir, units, {
      callLlm: llmReturning([{ members: [0, 1], target: 0 }]),
    });
    const result = await analyzeEvidenceInput(makeInput(units), deps);
    expect(result.status).toBe("done");
    if (result.status !== "done") return;
    expect(result.rejections.some((r) => r.reason === "EVIDENCE_PROJECT_CONFLICT")).toBe(true);
    expect(result.groupIds).toHaveLength(0);
    expect(result.completed).toBe(false);
  });

  it("送前重查异常零发送（模型零调用，重试前同样重查）；落前重查异常零写入", async () => {
    const { engine, realDir, ids, hashes, rangeHashes } = makeEngineWithRecords();
    const units = makeUnits(ids, hashes, rangeHashes);
    let llmCalls = 0;
    const sendChecks: number[] = [];
    const persistBlocked = makeDeps(engine, realDir, units, {
      callLlm: async () => {
        llmCalls += 1;
        return llmReturning([{ members: [0, 1], target: 0 }])();
      },
      recheckBeforeSend: () => {
        sendChecks.push(llmCalls);
      },
      recheckBeforePersist: () => {
        throw new Error("已撤销");
      },
    });
    const persistResult = await analyzeEvidenceInput(makeInput(units), persistBlocked);
    expect(persistResult.status).toBe("persist_blocked");
    expect(llmCalls).toBe(1);
    // 发送前重查恰好在每次调用前执行一次。
    expect(sendChecks).toEqual([0]);

    let blockedCalls = 0;
    const blocked = makeDeps(engine, realDir, units, {
      callLlm: async () => {
        blockedCalls += 1;
        return { content: "垃圾输出", finish_reason: "stop" };
      },
      recheckBeforeSend: () => {
        throw new Error("授权缺失");
      },
    });
    const blockedResult = await analyzeEvidenceInput(makeInput(units), blocked);
    expect(blockedResult.status).toBe("blocked_pre_send");
    expect(blockedCalls).toBe(0);
    expect(
      (engine.db.prepare("SELECT COUNT(*) AS c FROM evidence_groups").get() as { c: number }).c,
    ).toBe(0);
    expect(
      (engine.db.prepare("SELECT COUNT(*) AS c FROM evidence_watermarks").get() as { c: number }).c,
    ).toBe(0);
  });

  it("完成水位：同集合同版本零重发；换模型或提示词重算；合法无组记完成", async () => {
    const { engine, realDir, ids, hashes, rangeHashes } = makeEngineWithRecords();
    const units = makeUnits(ids, hashes, rangeHashes);
    let llmCalls = 0;
    const deps = makeDeps(engine, realDir, units, {
      callLlm: async () => {
        llmCalls += 1;
        return { content: '{"groups":[]}', finish_reason: "stop" };
      },
    });
    const first = await analyzeEvidenceInput(makeInput(units), deps);
    expect(first.status).toBe("done");
    if (first.status !== "done") return;
    expect(first.completed).toBe(true);
    expect(first.groupIds).toHaveLength(0);
    const callsAfterFirst = llmCalls;

    const second = await analyzeEvidenceInput(makeInput(units), deps);
    expect(second.status).toBe("already_completed");
    expect(llmCalls).toBe(callsAfterFirst);

    // 换模型指纹 → 输出版本变化 → 重算（重发）。
    const changedModel = makeDeps(engine, realDir, units, {
      callLlm: async () => {
        llmCalls += 1;
        return { content: '{"groups":[]}', finish_reason: "stop" };
      },
      modelFingerprint: "fp-2",
    });
    const third = await analyzeEvidenceInput(makeInput(units), changedModel);
    expect(third.status).toBe("done");
    expect(llmCalls).toBe(callsAfterFirst + 1);
  });

  it("模型输出连续非法 → 整份作废零写入；PII skip 零发送", async () => {
    const { engine, realDir, ids, hashes, rangeHashes } = makeEngineWithRecords();
    const units = makeUnits(ids, hashes, rangeHashes);
    const invalid = makeDeps(engine, realDir, units, {
      callLlm: async () => ({ content: "{}", finish_reason: "stop" }),
    });
    const invalidResult = await analyzeEvidenceInput(makeInput(units), invalid);
    expect(invalidResult.status).toBe("model_invalid");
    expect(
      (engine.db.prepare("SELECT COUNT(*) AS c FROM evidence_groups").get() as { c: number }).c,
    ).toBe(0);
    expect(
      (engine.db.prepare("SELECT COUNT(*) AS c FROM evidence_watermarks").get() as { c: number }).c,
    ).toBe(0);

    const skipped = makeDeps(engine, realDir, units, { guardAction: "skip" });
    const skipResult = await analyzeEvidenceInput(makeInput(units), skipped);
    expect(skipResult.status).toBe("pii_skipped");
  });

  it("输入集合哈希与顺序无关（重排去重天然同集合）", () => {
    const units = makeUnits(["a", "b", "c"], ["h1", "h2", "h3"]);
    const reordered = [units[2]!, units[0]!, units[1]!];
    expect(computeEvidenceInputSetHash(units)).toBe(computeEvidenceInputSetHash(reordered));
  });

  it("validateEvidenceProposals 直接校验：映射越界即伪造、幸存目标必需；同成员快照去重", () => {
    const units = makeUnits(["a", "b"], ["h1", "h2"]);
    const byShort = new Map([
      ["E1", units[0]!],
      ["E2", units[1]!],
    ]);
    const baseDeps = {
      resolveShortId: (shortId: string) => byShort.get(shortId) ?? null,
      verifyMemberRange: () => true,
      isVisible: () => true,
      anchorEvidenceId: units[0]!.evidenceId,
    };
    const forged = validateEvidenceProposals(
      [
        {
          topic: "t",
          event_type: "observed",
          target_ref: "E1",
          rationale: "r",
          members: [{ evidence_id: "E1" }, { evidence_id: "E3" }],
        },
      ],
      baseDeps,
    );
    expect(forged.accepted).toHaveLength(0);
    expect(forged.rejected.map((r) => r.reason)).toContain("EVIDENCE_MEMBER_FORGED");

    // 同成员快照去重（校验后做）：换事件类型/换目标不重复建组，duplicatesDropped 计数。
    const deduped = validateEvidenceProposals(
      [
        {
          topic: "t1",
          event_type: "observed",
          target_ref: "E1",
          rationale: "r",
          members: [{ evidence_id: "E1" }, { evidence_id: "E2" }],
        },
        {
          topic: "t2",
          event_type: "retested",
          target_ref: "E2",
          rationale: "r",
          members: [{ evidence_id: "E2" }, { evidence_id: "E1" }],
        },
      ],
      baseDeps,
    );
    expect(deduped.accepted).toHaveLength(1);
    expect(deduped.duplicatesDropped).toBe(1);
    expect(deduped.rejected).toHaveLength(0);

    // corrected 自指（目标 = 变更起点）→ 拒绝。
    const selfRef = validateEvidenceProposals(
      [
        {
          topic: "t",
          event_type: "corrected",
          target_ref: "E1",
          rationale: "r",
          members: [{ evidence_id: "E1" }, { evidence_id: "E2" }],
        },
      ],
      baseDeps,
    );
    expect(selfRef.accepted).toHaveLength(0);
    expect(selfRef.rejected.map((r) => r.reason)).toContain("EVIDENCE_SELF_REFERENCE");
  });
});
