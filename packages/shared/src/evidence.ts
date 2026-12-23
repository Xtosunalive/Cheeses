import { z } from "zod";

/**
 * v3.7 历史证据闭环共享契约（契约 06 §一.3「历史证据」/ ADR-118–120，W1 落地真身）：
 * - 权威存储在 `.cheeses/collab.sqlite`（2.3.0）八张新表，DDL 真身见
 *   `apps/server/src/core/collab-evidence-schema.ts`；`KnowledgePackSchema` 仅作读侧投影
 *   （两处「对照原文」与内部 AI 取材共用），不落任何表；
 * - 旧概念证据 `EvidenceSchema`（`entities.ts`）继续兼容，本文件不替代它；
 * - 按职责分组：① 源版本观察 ② 证据片段 ③ 候选证据组（提案与登记）
 *   ④ 事件候选 ⑤ 读侧动态知识包。SQL 约束与事件 Schema 同口径：
 *   observed 与目标互斥、其余类型必须带成对目标、禁自指与跨组依赖。
 * 全部 Schema 为 `strictObject`：缺字段、多余字段、非法状态与不合法成员一律拒绝。
 */

/** 库实例标识（历史写入器绑定目标库，跨库成员与依赖一律拒绝，ADR-119）。 */
const LibraryIdSchema = z.string().min(1);

/** 组状态（契约 07 §五）：有效、待核对、已失效三态固定。 */
export const EVIDENCE_GROUP_STATUSES = ["valid", "needs_review", "stale"] as const;

/** 组分析状态（契约 07 §五 / UI-R9-01）：待分析、已分析、无效、「未分析，无 AI 授权」。 */
export const EVIDENCE_GROUP_ANALYSIS_STATUSES = [
  "pending",
  "analyzed",
  "invalid",
  "unauthorized",
] as const;

/** 事件候选固定类型（UI-R24-03）：观察、补充、更正、复验、冲突；未注册类型拒绝。 */
export const EVIDENCE_EVENT_TYPES = [
  "observed",
  "supplemented",
  "corrected",
  "retested",
  "conflicted",
] as const;

/** 事件状态机（UI-R24-03）：proposed 经核验至 structurally_valid / needs_review / rejected，依据失效转 stale。 */
export const EVIDENCE_EVENT_STATUSES = [
  "proposed",
  "structurally_valid",
  "needs_review",
  "rejected",
  "stale",
] as const;

type EvidenceEventType = (typeof EVIDENCE_EVENT_TYPES)[number];

/** 事件字段级结构规则（SQL CHECK、事件 Schema 与知识包共用口径）。 */
interface EvidenceEventFields {
  readonly event_id: string;
  readonly event_type: EvidenceEventType;
  readonly source_evidence_id: string;
  readonly target_evidence_id?: string | null;
  readonly target_sequence?: number | null;
  readonly depends_on_event_id?: string | null;
}

/**
 * 事件字段规则统一谓词：observed 与目标互斥、其余类型必须带成对目标、target 与前序依赖
 * 不得自指。返回首个违规原因，合法返回 null。
 */
function evidenceEventFieldIssue(event: EvidenceEventFields): string | null {
  const hasTarget = event.target_evidence_id != null;
  const hasSequence = event.target_sequence != null;
  if (hasTarget !== hasSequence) return "target_evidence_id 与 target_sequence 必须成对出现";
  if (event.event_type === "observed") {
    if (hasTarget) return "observed 事件不带 target";
  } else if (!hasTarget) {
    return "补充、更正、复验与冲突事件必须带 target";
  }
  if (hasTarget && event.target_evidence_id === event.source_evidence_id) {
    return "target 不得自指 source";
  }
  if (event.depends_on_event_id != null && event.depends_on_event_id === event.event_id) {
    return "depends_on_event_id 不得自指";
  }
  return null;
}

const EVENT_FIELD_RULES_MESSAGE =
  "evidence_event 结构不合法：target 须成对、observed 与目标互斥、其余类型必须带目标、禁自指";

// --- 职责一：源版本观察（每库每次观察独立序号，ADR-118 / ADR-119） ---

/**
 * 一次观察：`source_sequence` 每库单调递增（与写入同事务分配），同一次扫描一个文档记一行，
 * 零原段的观察也成行（A→B→A 中 B 无原段仍是一条观察）。`batch_id` 为采集批次，
 * `initial_batch` 标记首次导入初始批（批内序号不判先后）。同哈希重扫不新增行、
 * 同身份同内容移位更新定位等幂等与归属规则由程序判定（W2），存储层不按内容唯一。
 * 片段行的 `(library_id, source_sequence, document_id, content_hash)` 须与观察行一致（外键）。
 */
export const SourceVersionSchema = z.strictObject({
  library_id: LibraryIdSchema,
  source_sequence: z.number().int().min(1),
  document_id: z.string().min(1),
  relative_path: z.string().min(1),
  content_hash: z.string().min(1),
  batch_id: z.string().min(1),
  initial_batch: z.boolean(),
  excerpt_count: z.number().int().min(0),
  observed_at: z.string().min(1),
});
export type SourceVersion = z.infer<typeof SourceVersionSchema>;

// --- 职责二：证据片段（只存片段，不存整篇，ADR-118） ---

/**
 * 证据记录：一次摘录按库、文档、观察序号、起止行和范围哈希识别（契约 06 §证据留存与恢复），
 * 身份四元组须指向同库同文档同哈希的一条观察。`excerpt` 为空串表示只留定位与哈希
 * （排除只留哈希与序号 / 超限额块实时回读）；`range_hash` 为多行范围哈希，`excerpt_sha256`
 * 为片段哈希。
 */
export const EvidenceRecordSchema = z
  .strictObject({
    evidence_id: z.string().min(1),
    library_id: LibraryIdSchema,
    document_id: z.string().min(1),
    source_sequence: z.number().int().min(1),
    content_hash: z.string().min(1),
    start_line: z.number().int().min(1),
    end_line: z.number().int().min(1),
    range_hash: z.string().min(1),
    excerpt: z.string(),
    excerpt_sha256: z.string().min(1),
    captured_at: z.string().min(1),
  })
  .refine((record) => record.end_line >= record.start_line, {
    message: "evidence.end_line 必须不小于 start_line",
  });
export type EvidenceRecord = z.infer<typeof EvidenceRecordSchema>;

/** 纯谓词：该记录是否仍保留片段原文（false = 仅定位与哈希，读侧须实时回读）。 */
export function hasExcerptContent(record: Pick<EvidenceRecord, "excerpt">): boolean {
  return record.excerpt.length > 0;
}

// --- 职责三：候选证据组（模型提案与登记形态，F2） ---

/**
 * 模型提交的组成员引用（UI-R9-02）：模型只提证据编号；库、行号、序号等定位与身份归程序
 * 所有并由程序按编号对照真实记录解析。`strictObject` 拒绝模型越权提交的多余字段。
 */
export const EvidenceGroupMemberSchema = z.strictObject({
  evidence_id: z.string().min(1),
});
export type EvidenceGroupMember = z.infer<typeof EvidenceGroupMemberSchema>;

/**
 * 模型提案（UI-R9-02 / ADR-120）：模型只提交成员编号、主题、事件类型、目标和理由；
 * 组身份、库、状态、水位由程序判定。至少 2 个不同成员（不足作废），重复成员与
 * 未注册事件类型在此硬拦；伪造编号、错摘录、越权成员由程序对照真实记录拒绝（W3）。
 */
export const EvidenceGroupProposalSchema = z
  .strictObject({
    topic: z.string().trim().min(1),
    event_type: z.enum(EVIDENCE_EVENT_TYPES),
    target_ref: z.string().trim().min(1),
    rationale: z.string().trim().min(1),
    members: z.array(EvidenceGroupMemberSchema).min(2),
  })
  .refine(
    (proposal) =>
      new Set(proposal.members.map((member) => member.evidence_id)).size ===
      proposal.members.length,
    { message: "evidence_group_proposal.members 存在重复成员编号" },
  );
export type EvidenceGroupProposal = z.infer<typeof EvidenceGroupProposalSchema>;

/**
 * 已登记的候选证据组（存储形态，成员行见 `evidence_group_members` 表）。组不是正式概念、
 * 事件不是正式关系：候选区零写入、图谱与 MCP 零渲染。完成四条件（ADR-120）中的
 * 模型指纹、提示词版本、输入证据集合哈希与输出版本记录在组行上，水位独立记
 * `evidence_watermarks`（输入集合哈希 + 输出版本）。`analysis_status = "analyzed"`
 * 表示成功分析，四项指纹字段必须齐备（DDL CHECK 同口径）。
 */
export const EvidenceGroupSchema = z
  .strictObject({
    group_id: z.string().min(1),
    library_id: LibraryIdSchema,
    topic: z.string().trim().min(1),
    target_ref: z.string().trim().min(1),
    rationale: z.string(),
    status: z.enum(EVIDENCE_GROUP_STATUSES),
    status_reason: z.string(),
    analysis_status: z.enum(EVIDENCE_GROUP_ANALYSIS_STATUSES),
    analysis_reason: z.string(),
    model_id: z.string(),
    prompt_ver: z.string(),
    input_set_hash: z.string(),
    output_ver: z.string(),
    created_at: z.string().min(1),
    updated_at: z.string().min(1),
  })
  .refine(
    (group) =>
      group.analysis_status !== "analyzed" ||
      (group.model_id !== "" &&
        group.prompt_ver !== "" &&
        group.input_set_hash !== "" &&
        group.output_ver !== ""),
    { message: "evidence_group.analysis_status=analyzed 时指纹、版本与输入集合哈希必须齐备" },
  );
export type EvidenceGroup = z.infer<typeof EvidenceGroupSchema>;

// --- 职责四：事件候选（F3；失效由程序状态机判定，ADR-120） ---

/**
 * 事件候选：`source` 与 `target` 为本组两名成员（DDL 外键强制），observed 为基线事件不带
 * target，其余类型必须带成对 target 且不得自指。`depends_on_event_id` 为明确的前序事件
 * 依赖（如 D 只修正「C→A」这一对时指向 C→A 事件），不得自指且限同组（DDL 外键强制）。
 * 倒序、缺序与重复纠正等动态状态机迁移归 W4（初始批序号不判先后，ADR-119）。
 */
export const EvidenceEventSchema = z
  .strictObject({
    event_id: z.string().min(1),
    library_id: LibraryIdSchema,
    group_id: z.string().min(1),
    event_type: z.enum(EVIDENCE_EVENT_TYPES),
    status: z.enum(EVIDENCE_EVENT_STATUSES),
    status_reason: z.string(),
    source_evidence_id: z.string().min(1),
    source_sequence: z.number().int().min(1),
    target_evidence_id: z.string().min(1).optional(),
    target_sequence: z.number().int().min(1).optional(),
    depends_on_event_id: z.string().min(1).optional(),
    rationale: z.string(),
    created_at: z.string().min(1),
  })
  .refine((event) => evidenceEventFieldIssue(event) === null, {
    message: EVENT_FIELD_RULES_MESSAGE,
  });
export type EvidenceEvent = z.infer<typeof EvidenceEventSchema>;

// --- 职责五：读侧动态知识包（仅投影，不落表；两处「对照原文」与内部 AI 取材共用） ---

const KnowledgePackGroupShape = z.strictObject({
  group_id: z.string().min(1),
  topic: z.string().min(1),
  /**
   * 模型提案目标解析的真实证据编号；W5 起组被读者过滤（成员不可见或失配剔除）时统一
   * 置空串——过滤后的组不外泄目标角色（可见与否均不区分，防侧信号），投影也绝不伪造
   * 编号（UI-R22-03 / AC-R22-04）。存储层不变。
   */
  target_ref: z.string(),
  rationale: z.string(),
  status: z.enum(EVIDENCE_GROUP_STATUSES),
  status_reason: z.string(),
  analysis_status: z.enum(EVIDENCE_GROUP_ANALYSIS_STATUSES),
  analysis_reason: z.string(),
  members: z.array(
    z.strictObject({
      evidence_id: z.string().min(1),
      document_id: z.string().min(1),
      relative_path: z.string().min(1),
      source_sequence: z.number().int().min(1),
      start_line: z.number().int().min(1),
      end_line: z.number().int().min(1),
      range_hash: z.string().min(1),
      event_date: z.string().nullable(),
      excerpt: z.string(),
      /** 显式 frontmatter.project（缺省 null；UI 以「可能相关」明示无项目关联）。 */
      project_scope: z.string().nullable().default(null),
    }),
  ),
});

const KnowledgePackEventShape = z.strictObject({
  event_id: z.string().min(1),
  group_id: z.string().min(1),
  event_type: z.enum(EVIDENCE_EVENT_TYPES),
  status: z.enum(EVIDENCE_EVENT_STATUSES),
  status_reason: z.string(),
  source_evidence_id: z.string().min(1),
  source_sequence: z.number().int().min(1),
  target_evidence_id: z.string().min(1).nullable(),
  target_sequence: z.number().int().min(1).nullable(),
  depends_on_event_id: z.string().min(1).nullable(),
  rationale: z.string(),
});

/**
 * 知识包跨记录一致性：无重复组/成员/事件 ID，组至少保留一名可见成员（全不可见的组整组
 * 不出现），跨组复现的同一 evidence_id 须对应同一文档、序号、起止行与范围哈希，事件归属
 * 真实组且源与目标都是本组成员并与成员序号一致，前序依赖同组且无悬空，成员行范围合法，
 * 事件字段规则与存储 Schema 同口径。对外不可见的记录不得借投影补回；观察序号先后、
 * 倒序纠正等循环时序规则留 W4 状态机。
 */
function knowledgePackConsistencyIssue(pack: {
  readonly groups: ReadonlyArray<z.infer<typeof KnowledgePackGroupShape>>;
  readonly events: ReadonlyArray<z.infer<typeof KnowledgePackEventShape>>;
}): string | null {
  const groupIds = new Set<string>();
  const membersByGroup = new Map<string, Map<string, number>>();
  const identitiesByEvidence = new Map<
    string,
    z.infer<typeof KnowledgePackGroupShape>["members"][number]
  >();
  for (const group of pack.groups) {
    if (groupIds.has(group.group_id)) return `重复组 ${group.group_id}`;
    groupIds.add(group.group_id);
    if (group.members.length === 0) return `组 ${group.group_id} 没有可见成员`;
    const members = new Map<string, number>();
    for (const member of group.members) {
      if (members.has(member.evidence_id))
        return `组 ${group.group_id} 重复成员 ${member.evidence_id}`;
      if (member.end_line < member.start_line) return `成员 ${member.evidence_id} 行范围非法`;
      const known = identitiesByEvidence.get(member.evidence_id);
      if (
        known &&
        (known.document_id !== member.document_id ||
          known.source_sequence !== member.source_sequence ||
          known.start_line !== member.start_line ||
          known.end_line !== member.end_line ||
          known.range_hash !== member.range_hash)
      ) {
        return `成员 ${member.evidence_id} 跨组身份不一致`;
      }
      if (!known) identitiesByEvidence.set(member.evidence_id, member);
      members.set(member.evidence_id, member.source_sequence);
    }
    membersByGroup.set(group.group_id, members);
  }
  const eventsById = new Map<string, z.infer<typeof KnowledgePackEventShape>>();
  for (const event of pack.events) {
    if (eventsById.has(event.event_id)) return `重复事件 ${event.event_id}`;
    eventsById.set(event.event_id, event);
    const members = membersByGroup.get(event.group_id);
    if (!members) return `事件 ${event.event_id} 归属的组 ${event.group_id} 不在知识包内`;
    const fieldIssue = evidenceEventFieldIssue(event);
    if (fieldIssue !== null) return `事件 ${event.event_id} ${fieldIssue}`;
    if (members.get(event.source_evidence_id) !== event.source_sequence) {
      return `事件 ${event.event_id} 的 source 不是本组成员或序号不符`;
    }
    if (event.target_evidence_id != null) {
      const targetSequence = event.target_sequence ?? 0;
      if (members.get(event.target_evidence_id) !== targetSequence) {
        return `事件 ${event.event_id} 的 target 不是本组成员或序号不符`;
      }
    }
  }
  for (const event of pack.events) {
    if (event.depends_on_event_id == null) continue;
    const dependency = eventsById.get(event.depends_on_event_id);
    if (!dependency || dependency.group_id !== event.group_id) {
      return `事件 ${event.event_id} 的前序依赖悬空或跨组`;
    }
  }
  return null;
}

/**
 * 知识包：按库、读者权限和状态生成的只读投影（`knowledge.pack` 能力，W5 交付）。
 * 组名、计数、原因与日期均按当前读者重算；成员全部不可见的组整组不出现（ADR-120）。
 * 事件形态与 SQL 存储一致并复用同一套事件字段规则与跨记录一致性校验。
 * `history_started_at` 取 `evidence_history_starts`：恢复 2.2.0 旧包后有值且界面须提示
 * 「历史记录无法从原文重建」，新装库为 null。
 */
export const KnowledgePackSchema = z
  .strictObject({
    library_id: LibraryIdSchema,
    generated_at: z.string().min(1),
    history_started_at: z.string().min(1).nullable(),
    groups: z.array(KnowledgePackGroupShape).default([]),
    events: z.array(KnowledgePackEventShape).default([]),
  })
  .refine((pack) => knowledgePackConsistencyIssue(pack) === null, {
    message:
      "knowledge_pack 不一致：事件须归属真实组并引用本组成员（序号一致）、依赖同组无悬空、无重复 ID、行范围合法",
  });
export type KnowledgePack = z.infer<typeof KnowledgePackSchema>;
