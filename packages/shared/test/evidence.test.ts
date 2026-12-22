import {
  ConceptFrontmatterSchema,
  EvidenceEventSchema,
  EvidenceGroupMemberSchema,
  EvidenceGroupProposalSchema,
  EvidenceGroupSchema,
  EvidenceRecordSchema,
  EvidenceSchema,
  KnowledgePackSchema,
  SourceVersionSchema,
  hasExcerptContent,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";

/**
 * v3.7 W1 历史证据共享契约（packages/shared/src/evidence.ts 真身，ADR-118–120）：
 * 七个新 Schema 拒绝缺字段、非法状态与不合法成员（重复/越权成员、自指事件、半对目标）；
 * 模型提案只提成员编号、主题、事件类型、目标与理由（UI-R9-02）；观察行支持零原段
 * A→B→A；支持只留定位与哈希的片段形态；旧概念证据 `EvidenceSchema` 保持兼容。
 */

const observationBase = {
  library_id: "lib-1",
  source_sequence: 1,
  document_id: "doc-1",
  relative_path: "notes/早班.md",
  content_hash: "sha256:aaa",
  batch_id: "batch-1",
  initial_batch: true,
  excerpt_count: 1,
  observed_at: "2026-12-22T00:00:00.000Z",
};

describe("SourceVersionSchema（每库每次观察独立序号，支持零原段）", () => {
  it("parses observations with and without excerpts", () => {
    expect(SourceVersionSchema.parse(observationBase).initial_batch).toBe(true);
    // A→B→A 中间观察零原段也成行
    expect(
      SourceVersionSchema.safeParse({
        ...observationBase,
        source_sequence: 2,
        document_id: "doc-1",
        content_hash: "sha256:empty",
        initial_batch: false,
        excerpt_count: 0,
      }).success,
    ).toBe(true);
  });

  it("rejects missing fields, bad sequences and unknown keys", () => {
    expect(SourceVersionSchema.safeParse({ ...observationBase, source_sequence: 0 }).success).toBe(
      false,
    );
    expect(SourceVersionSchema.safeParse({ ...observationBase, batch_id: "" }).success).toBe(false);
    expect(SourceVersionSchema.safeParse({ ...observationBase, excerpt_count: -1 }).success).toBe(
      false,
    );
    const { observed_at: _dropped, ...missing } = observationBase;
    expect(SourceVersionSchema.safeParse(missing).success).toBe(false);
    expect(SourceVersionSchema.safeParse({ ...observationBase, extra: 1 }).success).toBe(false);
  });
});

describe("EvidenceRecordSchema（证据片段；支持只留定位与哈希）", () => {
  const valid = {
    evidence_id: "ev-1",
    library_id: "lib-1",
    document_id: "doc-1",
    source_sequence: 1,
    content_hash: "sha256:aaa",
    start_line: 3,
    end_line: 5,
    range_hash: "range:aaa",
    excerpt: "排练厅打印两张票，早班怀疑卡纸。",
    excerpt_sha256: "sha256:bbb",
    captured_at: "2026-12-22T00:00:00.000Z",
  };

  it("parses full excerpt records", () => {
    expect(EvidenceRecordSchema.parse(valid).range_hash).toBe("range:aaa");
  });

  it("accepts locator+hash-only records (excerpt emptied) and flags them via hasExcerptContent", () => {
    const evicted = { ...valid, excerpt: "" };
    expect(EvidenceRecordSchema.safeParse(evicted).success).toBe(true);
    expect(hasExcerptContent(EvidenceRecordSchema.parse(evicted))).toBe(false);
    expect(hasExcerptContent(EvidenceRecordSchema.parse(valid))).toBe(true);
  });

  it("rejects inverted line ranges, empty range_hash and unknown keys", () => {
    expect(EvidenceRecordSchema.safeParse({ ...valid, end_line: 2 }).success).toBe(false);
    expect(EvidenceRecordSchema.safeParse({ ...valid, range_hash: "" }).success).toBe(false);
    expect(EvidenceRecordSchema.safeParse({ ...valid, source_sequence: 0 }).success).toBe(false);
    expect(EvidenceRecordSchema.safeParse({ ...valid, excerpt_sha256: undefined }).success).toBe(
      false,
    );
    expect(EvidenceRecordSchema.safeParse({ ...valid, initial_batch: true }).success).toBe(false);
  });
});

describe("EvidenceGroupMemberSchema 与 EvidenceGroupProposalSchema（候选组提案）", () => {
  it("member reference carries only the evidence id and rejects program-owned fields", () => {
    expect(EvidenceGroupMemberSchema.parse({ evidence_id: "ev-1" }).evidence_id).toBe("ev-1");
    // 程序拥有库/行号/序号：模型越权提交即拒绝（UI-R9-02）
    expect(
      EvidenceGroupMemberSchema.safeParse({ evidence_id: "ev-1", library_id: "lib-1" }).success,
    ).toBe(false);
    expect(
      EvidenceGroupMemberSchema.safeParse({ evidence_id: "ev-1", start_line: 3 }).success,
    ).toBe(false);
    expect(EvidenceGroupMemberSchema.safeParse({}).success).toBe(false);
  });

  it("requires at least two distinct members and rejects duplicates or empties", () => {
    const proposal = {
      topic: "排练厅重复出票",
      event_type: "corrected" as const,
      target_ref: "concept:排练厅出票",
      rationale: "《复查》更正早晚班的卡纸猜测",
      members: [{ evidence_id: "ev-1" }, { evidence_id: "ev-2" }],
    };
    expect(EvidenceGroupProposalSchema.parse(proposal).members).toHaveLength(2);
    // 少于 2 个成员的提案直接拒绝
    expect(
      EvidenceGroupProposalSchema.safeParse({ ...proposal, members: [proposal.members[0]] })
        .success,
    ).toBe(false);
    expect(EvidenceGroupProposalSchema.safeParse({ ...proposal, members: [] }).success).toBe(false);
    // 重复成员编号拒绝
    expect(
      EvidenceGroupProposalSchema.safeParse({
        ...proposal,
        members: [{ evidence_id: "ev-1" }, { evidence_id: "ev-1" }],
      }).success,
    ).toBe(false);
  });

  it("rejects unregistered event types and blank topic/target/rationale", () => {
    const base = {
      topic: "主题",
      target_ref: "concept:x",
      rationale: "理由",
      members: [{ evidence_id: "ev-1" }, { evidence_id: "ev-2" }],
    };
    expect(EvidenceGroupProposalSchema.safeParse({ ...base, event_type: "guessed" }).success).toBe(
      false,
    );
    expect(
      EvidenceGroupProposalSchema.safeParse({ ...base, event_type: "observed", topic: "  " })
        .success,
    ).toBe(false);
    expect(
      EvidenceGroupProposalSchema.safeParse({ ...base, event_type: "observed", target_ref: "" })
        .success,
    ).toBe(false);
  });
});

describe("EvidenceGroupSchema（组登记与完成四条件指纹）", () => {
  const fingerprints = {
    model_id: "glm-5.3",
    prompt_ver: "pv1",
    input_set_hash: "set:aaa",
    output_ver: "ov1",
  };

  it("expresses a successful analysis with complete fingerprints", () => {
    const analyzed = {
      group_id: "grp-1",
      library_id: "lib-1",
      topic: "排练厅重复出票",
      target_ref: "concept:排练厅出票",
      rationale: "三篇同题互证",
      status: "valid",
      status_reason: "",
      analysis_status: "analyzed",
      analysis_reason: "",
      ...fingerprints,
      created_at: "2026-12-22T00:00:00.000Z",
      updated_at: "2026-12-22T00:00:00.000Z",
    };
    expect(EvidenceGroupSchema.parse(analyzed).analysis_status).toBe("analyzed");
    // 成功分析缺任一指纹即拒绝
    expect(EvidenceGroupSchema.safeParse({ ...analyzed, input_set_hash: "" }).success).toBe(false);
    expect(EvidenceGroupSchema.safeParse({ ...analyzed, output_ver: "" }).success).toBe(false);
    // 待分析允许空指纹
    expect(
      EvidenceGroupSchema.safeParse({
        ...analyzed,
        analysis_status: "pending",
        analysis_reason: "尚未配置模型",
        model_id: "",
        prompt_ver: "",
        input_set_hash: "",
        output_ver: "",
      }).success,
    ).toBe(true);
  });

  it("rejects illegal statuses", () => {
    const base = {
      group_id: "grp-1",
      library_id: "lib-1",
      topic: "主题",
      target_ref: "concept:x",
      rationale: "",
      status: "valid",
      status_reason: "",
      analysis_status: "invalid",
      analysis_reason: "原句核对失败",
      ...fingerprints,
      created_at: "2026-12-22T00:00:00.000Z",
      updated_at: "2026-12-22T00:00:00.000Z",
    };
    expect(EvidenceGroupSchema.safeParse({ ...base, status: "archived" }).success).toBe(false);
    expect(EvidenceGroupSchema.safeParse({ ...base, analysis_status: "done" }).success).toBe(false);
    expect(EvidenceGroupSchema.safeParse({ ...base, library_id: "" }).success).toBe(false);
    const { updated_at: _dropped, ...missing } = base;
    expect(EvidenceGroupSchema.safeParse(missing).success).toBe(false);
  });
});

describe("EvidenceEventSchema（事件候选与前序依赖）", () => {
  const eventBase = {
    event_id: "evt-2",
    library_id: "lib-1",
    group_id: "grp-1",
    event_type: "corrected",
    status: "proposed",
    status_reason: "",
    source_evidence_id: "ev-4",
    source_sequence: 4,
    target_evidence_id: "ev-1",
    target_sequence: 1,
    depends_on_event_id: "evt-1",
    rationale: "D 只修正 C 对 A 的解释（C→A）",
    created_at: "2026-12-22T00:00:00.000Z",
  };

  it("expresses D correcting the C→A pair via target and prior-event dependency", () => {
    expect(EvidenceEventSchema.parse(eventBase).depends_on_event_id).toBe("evt-1");
    // 依赖可省略（首条观察类事件）
    const { depends_on_event_id: _dep, ...standalone } = eventBase;
    expect(EvidenceEventSchema.safeParse(standalone).success).toBe(true);
  });

  it("requires paired target fields and rejects self-reference on both target and dependency", () => {
    // target 字段必须成对
    expect(
      EvidenceEventSchema.safeParse({ ...eventBase, target_sequence: undefined }).success,
    ).toBe(false);
    expect(
      EvidenceEventSchema.safeParse({ ...eventBase, target_evidence_id: undefined }).success,
    ).toBe(false);
    // 自指拒绝
    expect(
      EvidenceEventSchema.safeParse({
        ...eventBase,
        target_evidence_id: "ev-4",
        target_sequence: 4,
      }).success,
    ).toBe(false);
    expect(
      EvidenceEventSchema.safeParse({ ...eventBase, depends_on_event_id: "evt-2" }).success,
    ).toBe(false);
  });

  it("keeps observed target-less while other types require a target", () => {
    const { target_evidence_id: _t, target_sequence: _s, ...observed } = eventBase;
    expect(EvidenceEventSchema.safeParse({ ...observed, event_type: "observed" }).success).toBe(
      true,
    );
    expect(EvidenceEventSchema.safeParse({ ...observed, event_type: "conflicted" }).success).toBe(
      false,
    );
    expect(
      EvidenceEventSchema.safeParse({
        ...observed,
        event_type: "observed",
        target_evidence_id: "ev-1",
        target_sequence: 1,
      }).success,
    ).toBe(false);
  });

  it("rejects illegal statuses, unregistered types and missing fields", () => {
    expect(EvidenceEventSchema.safeParse({ ...eventBase, status: "staled" }).success).toBe(false);
    expect(EvidenceEventSchema.safeParse({ ...eventBase, event_type: "guess" }).success).toBe(
      false,
    );
    expect(EvidenceEventSchema.safeParse({ ...eventBase, source_sequence: 0 }).success).toBe(false);
    const { created_at: _dropped, ...missing } = eventBase;
    expect(EvidenceEventSchema.safeParse(missing).success).toBe(false);
  });
});

describe("KnowledgePackSchema（读侧投影，复用事件规则与跨记录一致性）", () => {
  const member = (id: string, sequence: number) => ({
    evidence_id: id,
    document_id: "doc-1",
    relative_path: "notes/早班.md",
    source_sequence: sequence,
    start_line: 3,
    end_line: 4,
    range_hash: `range:${id}`,
    event_date: null,
    excerpt: "",
  });
  const event = (overrides: Record<string, unknown>) => ({
    event_id: "evt-2",
    group_id: "grp-1",
    event_type: "corrected",
    status: "needs_review",
    status_reason: "",
    source_evidence_id: "ev-c",
    source_sequence: 2,
    target_evidence_id: "ev-a",
    target_sequence: 1,
    depends_on_event_id: "evt-1",
    rationale: "",
    ...overrides,
  });
  const evt1 = {
    event_id: "evt-1",
    group_id: "grp-1",
    event_type: "supplemented",
    status: "structurally_valid",
    status_reason: "",
    source_evidence_id: "ev-c",
    source_sequence: 2,
    target_evidence_id: "ev-a",
    target_sequence: 1,
    depends_on_event_id: null,
    rationale: "",
  };
  const evt2 = event({});
  const packBase = {
    library_id: "lib-1",
    generated_at: "2026-12-22T00:00:00.000Z",
    history_started_at: "2026-12-22T00:00:00.000Z",
    groups: [
      {
        group_id: "grp-1",
        topic: "排练厅重复出票",
        target_ref: "concept:排练厅出票",
        rationale: "",
        status: "needs_review",
        status_reason: "先后不明",
        analysis_status: "pending",
        analysis_reason: "尚未配置模型",
        members: [member("ev-a", 1), member("ev-c", 2)],
      },
    ],
    events: [evt1, evt2],
  };

  it("parses an empty pack for fresh libraries with null history start", () => {
    const pack = KnowledgePackSchema.parse({
      library_id: "lib-1",
      generated_at: "2026-12-22T00:00:00.000Z",
      history_started_at: null,
    });
    expect(pack.groups).toEqual([]);
    expect(pack.events).toEqual([]);
  });

  it("parses a consistent C→A plus D-corrects-the-pair pack", () => {
    expect(KnowledgePackSchema.parse(packBase).events[1]?.depends_on_event_id).toBe("evt-1");
    expect(KnowledgePackSchema.safeParse({ ...packBase, writable: true }).success).toBe(false);
    expect(KnowledgePackSchema.safeParse({ ...packBase, history_started_at: 3 }).success).toBe(
      false,
    );
  });

  it("rejects dangling references: unknown group, non-member source, sequence mismatch, dangling or cross-group dependency", () => {
    expect(
      KnowledgePackSchema.safeParse({ ...packBase, events: [evt1, event({ group_id: "grp-x" })] })
        .success,
    ).toBe(false);
    expect(
      KnowledgePackSchema.safeParse({
        ...packBase,
        events: [evt1, event({ source_evidence_id: "ev-x", source_sequence: 1 })],
      }).success,
    ).toBe(false);
    expect(
      KnowledgePackSchema.safeParse({ ...packBase, events: [evt1, event({ source_sequence: 9 })] })
        .success,
    ).toBe(false);
    expect(
      KnowledgePackSchema.safeParse({
        ...packBase,
        events: [evt1, event({ depends_on_event_id: "evt-9" })],
      }).success,
    ).toBe(false);
    // 依赖跨组：grp-2 拥有相同两名成员，事件本身完全合法，仅依赖 evt-1（grp-1）非法
    const otherGroup = {
      ...packBase.groups[0]!,
      group_id: "grp-2",
      members: [member("ev-a", 1), member("ev-c", 2)],
    };
    expect(
      KnowledgePackSchema.safeParse({
        ...packBase,
        groups: [packBase.groups[0]!, otherGroup],
        events: [
          evt1,
          event({
            event_id: "evt-y",
            group_id: "grp-2",
            source_evidence_id: "ev-c",
            source_sequence: 2,
            target_evidence_id: "ev-a",
            target_sequence: 1,
            depends_on_event_id: "evt-1",
          }),
        ],
      }).success,
    ).toBe(false);
  });

  it("reuses event field rules: corrected without target and observed with target are rejected", () => {
    const noTarget = { ...evt2, target_evidence_id: null, target_sequence: null };
    expect(KnowledgePackSchema.safeParse({ ...packBase, events: [evt1, noTarget] }).success).toBe(
      false,
    );
    expect(
      KnowledgePackSchema.safeParse({
        ...packBase,
        events: [evt1, event({ event_type: "observed" })],
      }).success,
    ).toBe(false);
  });

  it("rejects duplicate ids, duplicate members and illegal member ranges", () => {
    expect(KnowledgePackSchema.safeParse({ ...packBase, events: [evt1, evt1] }).success).toBe(
      false,
    );
    expect(
      KnowledgePackSchema.safeParse({ ...packBase, events: [evt1, event({ event_id: "evt-1" })] })
        .success,
    ).toBe(false);
    expect(
      KnowledgePackSchema.safeParse({
        ...packBase,
        groups: [packBase.groups[0]!, packBase.groups[0]!],
      }).success,
    ).toBe(false);
    const dupMember = {
      ...packBase.groups[0]!,
      members: [member("ev-a", 1), member("ev-a", 1)],
    };
    expect(KnowledgePackSchema.safeParse({ ...packBase, groups: [dupMember] }).success).toBe(false);
    const badRange = {
      ...packBase.groups[0]!,
      members: [{ ...member("ev-a", 1), start_line: 5, end_line: 4 }],
    };
    expect(KnowledgePackSchema.safeParse({ ...packBase, groups: [badRange] }).success).toBe(false);
  });

  it("rejects zero-member groups while empty pack and single visible member stay legal", () => {
    expect(
      KnowledgePackSchema.safeParse({
        ...packBase,
        groups: [{ ...packBase.groups[0]!, members: [] }],
        events: [],
      }).success,
    ).toBe(false);
    // 单条可见合法（读者可见成员只剩一条时按单条原文呈现）
    const single = {
      ...packBase,
      groups: [{ ...packBase.groups[0]!, members: [member("ev-a", 1)] }],
      events: [],
    };
    expect(KnowledgePackSchema.parse(single).groups[0]?.members).toHaveLength(1);
  });

  it("requires identical identity when the same evidence id spans groups", () => {
    // 同一 evidence_id 跨组复现且身份一致：合法（同一原句可属两个主题）
    const shared = {
      ...packBase,
      groups: [packBase.groups[0]!, { ...packBase.groups[0]!, group_id: "grp-2" }],
      events: [],
    };
    expect(KnowledgePackSchema.parse(shared).groups).toHaveLength(2);
    // 跨组身份错位（起止行不一致）拒绝
    const misplaced = {
      ...packBase,
      groups: [
        packBase.groups[0]!,
        {
          ...packBase.groups[0]!,
          group_id: "grp-2",
          members: [{ ...member("ev-a", 1), start_line: 9, end_line: 9 }],
        },
      ],
      events: [],
    };
    expect(KnowledgePackSchema.safeParse(misplaced).success).toBe(false);
    const shiftedSequence = {
      ...packBase,
      groups: [
        packBase.groups[0]!,
        { ...packBase.groups[0]!, group_id: "grp-2", members: [member("ev-a", 3)] },
      ],
      events: [],
    };
    expect(KnowledgePackSchema.safeParse(shiftedSequence).success).toBe(false);
  });
});

describe("旧概念证据 EvidenceSchema 兼容（entities.ts 不变）", () => {
  it("still parses legacy single-line evidence and rejects unknown keys", () => {
    const legacy = {
      document_id: "doc-1",
      relative_path: "notes/早班.md",
      content_hash: "sha256:aaa",
      locator: "L3",
      excerpt: "排练厅打印两张票，早班怀疑卡纸。",
    };
    expect(EvidenceSchema.parse(legacy).locator).toBe("L3");
    expect(EvidenceSchema.safeParse({ ...legacy, library_id: "lib-1" }).success).toBe(false);
    // 概念 frontmatter 证据数组继续工作
    const frontmatter = {
      spec_version: "1.0",
      id: "c-1",
      domain_ids: ["d-1"],
      name: "排练厅出票",
      summary: "排练厅出票问题",
      certification: "pending",
      ontology_version: 1,
      evidence: [legacy],
    };
    expect(ConceptFrontmatterSchema.parse(frontmatter).evidence).toHaveLength(1);
  });
});
