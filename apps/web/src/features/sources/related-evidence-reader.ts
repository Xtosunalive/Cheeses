import type {
  EvidenceGroupPreview,
  EvidenceMemberPreview,
  EvidenceRelation,
} from "./mock-related-evidence";

/** 按当前读者重算后的一组证据（确认包 E5、E8、E9、E14）。 */
export interface ReaderEvidenceGroup {
  group: Pick<EvidenceGroupPreview, "id" | "state">;
  /** 可见成员，按观察顺序。 */
  members: EvidenceMemberPreview[];
  /** 成员序号到读者可见编号的映射，不可见成员不在其中。 */
  numberOf: Map<number, number>;
  /** 全部成员可见且组已通过核对时才用模型主题，否则写「相关原句」。 */
  topic: string;
  /** 只保留所涉成员全部可见的缺口。 */
  gaps: string[];
  /** 组主题与关系标签来自模型时显示「AI 整理」标记。 */
  fromModel: boolean;
}

export function readerViewOf(group: EvidenceGroupPreview): ReaderEvidenceGroup {
  const members = group.members.filter(
    (member) =>
      !member.hiddenFromReader && !member.snippetDeleted && member.sourceGone !== "unreadable",
  );
  const numberOf = new Map(members.map((member, index) => [member.seq, index + 1]));
  const fromModel = group.state.kind === "status";
  const allVisible = members.length === group.members.length;
  const { state } = group;
  const readerState = allVisible
    ? state
    : state.kind === "analysis"
      ? { ...state, reason: "仅显示可见原句" }
      : { kind: state.kind, status: state.status };
  return {
    group: { id: group.id, state: readerState },
    members,
    numberOf,
    topic: fromModel && allVisible && group.topic ? group.topic : "相关原句",
    gaps: group.gaps
      .filter((gap) => gap.involves.every((seq) => numberOf.has(seq)))
      .map((gap) => gap.text),
    fromModel:
      fromModel &&
      (allVisible ||
        members.some((member) =>
          member.relations.some((relation) => relationLabelOf(relation, numberOf) !== null),
        )),
  };
}

/**
 * 关系标签（确认包 E9）：被驳回的事件不显示，指向不可见成员的标签不显示，
 * 序号换成读者可见编号，提出或待核对的事件在标签后加「（待核对）」。
 */
export function relationLabelOf(
  relation: EvidenceRelation,
  numberOf: Map<number, number>,
): string | null {
  if (relation.status === "rejected") {
    return null;
  }
  const suffix = relation.status === "structurally_valid" ? "" : "（待核对）";
  const ref = numberOf.get(relation.ref);
  if (ref === undefined) {
    return null;
  }
  const text = {
    retest: "后续复验",
    corrected_by: `被第 ${ref} 条更正`,
    corrects: `更正第 ${ref} 条`,
    supplements: `补充第 ${ref} 条`,
    conflicts: `与第 ${ref} 条冲突`,
  }[relation.kind];
  return `${text}${suffix}`;
}
