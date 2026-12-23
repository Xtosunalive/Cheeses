import { EVIDENCE_EVENT_TYPES } from "@cheeses/shared";

/**
 * v3.7 W4 F3 事件候选程序状态机（纯逻辑，零 IO、零模型调用；UI-R24-03 / AC-R24-03 /
 * AC-R24-04 / ADR-119 / ADR-120）：
 * - 事件候选一律由程序按本机一次性核验并落定状态：structurally_valid 只表**可追溯**
 * （端点、顺序、依赖可证），不代表内容可信；needs_review 留待人工或后续观察；
 * rejected 终态拒绝。每次迁移写固定机器原因（status_reason），任何拒绝可追溯；
 * - rejected：未注册类型、非 observed 缺成对 target、自指、重复（同一来源+类型+目标
 *   已有存活事件）、倒序（可比场合 target 不早于 source：观察序号或批次边界可证时）；
 * - needs_review：缺序（初始批内序号无资格且无正文日期可比，「先后不明」）、
 *   同日不明、时间矛盾（event_date 与序号/批次边界矛盾，「说法不同」）；
 * - structurally_valid：observed 基线；或来源严格晚于目标——观察序号、批次边界
 *   （初始批严格早于后续观察）或批内正文日期三者之一可证；
 * - 初始批内序号不判先后（ADR-119）：批内行序、文件名、扫描顺序、修改时间一律不得
 *   充当更正依据（AC-R24-04），只有正文明确日期能分先后；同批无日期则两种说法并存；
 *   同批的后续观察同口径（同批序号只是批内行序，两支说法并存待核对，绝不以序号定向）；
 * - 复验（retested）与其他类型同样只过结构核验，只证明复验当时，不得倒推历史观察
 *   成立；本机不设任何「借 retested 升级其他事件」的规则（AC-R24-03）；
 * - 归属不唯一（目标成员在库内有多条存活先前一对）或唯一前序跨组不可绑定 →
 *   needs_review 明确待核，不盲选绑定（UI-R24-02「归属不唯一留待核对」）；倒序等
 *   结构硬伤仍拒绝；旧对消失不把依赖未定的事件自动提升为已定。
 */

/** 事件状态机固定结论（与 EVIDENCE_EVENT_STATUSES 中三个核验终态对应；stale 由失效引擎判定）。 */
type EvidenceEventVerdictStatus = "structurally_valid" | "needs_review" | "rejected";

export interface EvidenceEventVerdict {
  readonly status: EvidenceEventVerdictStatus;
  /** 固定机器原因（可带冒号后缀定位具体对象；不含任何原句或模型自由文本）。 */
  readonly statusReason: string;
}

/** 参与核验的一名成员事实：观察序号、是否初始批、批次标识（可选）、正文明确日期（未知为 null）。 */
export interface EvidenceEventMemberFacts {
  readonly evidenceId: string;
  readonly sourceSequence: number;
  readonly initialBatch: boolean;
  /**
   * 采集批次标识（`source_versions.batch_id`；真实成员事实恒携带）。同批后续观察的
   * 序号只是批内行序/扫描顺序（AC-R24-04），无资格判先后；缺省（无批次事实）按既有
   * 序号口径处理，供纯状态机既有用例与未知场合。
   */
  readonly batchId?: string | null;
  readonly eventDate: string | null;
}

export interface EvidenceEventEvaluationInput {
  readonly eventType: string;
  readonly source: EvidenceEventMemberFacts;
  /** observed 无目标；其余类型必须带成对目标（与共享 Schema / DDL CHECK 同口径）。 */
  readonly target: EvidenceEventMemberFacts | null;
  /** 同组同一（来源,类型,目标）已存在的存活事件编号；非空即重复拒绝。 */
  readonly duplicateOfEventId: string | null;
  /**
   * 目标成员当前在库内的存活「先前一对」数量（以该目标为源的 structurally_valid 事件，
   * 库级跨组计数；缺省/未知不参与判定）。≥2 即归属不唯一（UI-R24-02「归属不唯一留待
   * 核对」）：新事件无法唯一确定修正/补充哪一对，保留原句并明确待核，绝不盲选绑定。
   */
  readonly targetPriorPairCount?: number;
  /**
   * 恰一条存活先前一对时，该对是否**可绑定为本事件的 depends_on**（depends_on 是同组
   * 外键：跨组唯一前序不可绑定）。不可绑定 = 依赖无法确定，与多目标同口径保守明确待核
   * （UI-R24-02/03；绝不静默当作无依赖的已定事件）。缺省 = 可绑定（既有用例零变化）。
   */
  readonly targetPriorPairBindable?: boolean;
}

const REGISTERED_EVENT_TYPES: readonly string[] = EVIDENCE_EVENT_TYPES;

/** 取 ISO 日期部分（前 10 位）用于先后比较；非日期形态返回 null（视为未知）。 */
function dateKey(eventDate: string | null): string | null {
  if (eventDate == null || !/^\d{4}-\d{2}-\d{2}/.test(eventDate)) return null;
  return eventDate.slice(0, 10);
}

/** 双方日期已知且来源日期严格早于目标：与「来源更晚才成立」的更正/补充结论矛盾。 */
function datesContradictOrder(
  source: EvidenceEventMemberFacts,
  target: EvidenceEventMemberFacts,
): boolean {
  const sourceDate = dateKey(source.eventDate);
  const targetDate = dateKey(target.eventDate);
  return sourceDate != null && targetDate != null && sourceDate < targetDate;
}

/**
 * 单条事件候选核验：按 未注册类型 → target 成对 → 自指 → 重复 → 顺序与日期 逐项判定，
 * 返回首个命中结论（与共享 Schema 字段规则同口径，SQL CHECK 为存储层兜底）。
 */
export function evaluateEvidenceEventCandidate(
  input: EvidenceEventEvaluationInput,
): EvidenceEventVerdict {
  const { eventType, source, target, duplicateOfEventId } = input;
  if (!REGISTERED_EVENT_TYPES.includes(eventType)) {
    return { status: "rejected", statusReason: "EVIDENCE_EVENT_TYPE_UNREGISTERED" };
  }
  if (eventType === "observed") {
    if (duplicateOfEventId != null) {
      return { status: "rejected", statusReason: `EVIDENCE_EVENT_DUPLICATE:${duplicateOfEventId}` };
    }
    return { status: "structurally_valid", statusReason: "EVIDENCE_EVENT_BASELINE_OBSERVED" };
  }
  if (target == null) {
    return { status: "rejected", statusReason: "EVIDENCE_EVENT_TARGET_REQUIRED" };
  }
  if (target.evidenceId === source.evidenceId) {
    return { status: "rejected", statusReason: "EVIDENCE_EVENT_SELF_REFERENCE" };
  }
  if (duplicateOfEventId != null) {
    return { status: "rejected", statusReason: `EVIDENCE_EVENT_DUPLICATE:${duplicateOfEventId}` };
  }
  const ordering = evaluateEventOrdering(source, target);
  // 归属不唯一（目标有多条存活先前一对）或唯一前序不可绑定（跨组，depends_on 同组
  // 外键）→ 保留原句明确待核（UI-R24-02/03）；结构硬伤（倒序拒绝）优先于待核，
  // 绝不把结构性错误降级成「待人工」，也绝不把依赖未定的事件当无依赖已定事件。
  if (ordering.status === "rejected") return ordering;
  const priorPairCount = input.targetPriorPairCount ?? 0;
  if (priorPairCount >= 2) {
    return { status: "needs_review", statusReason: "EVIDENCE_EVENT_TARGET_AMBIGUOUS" };
  }
  if (priorPairCount === 1 && input.targetPriorPairBindable === false) {
    return { status: "needs_review", statusReason: "EVIDENCE_EVENT_TARGET_UNBINDABLE" };
  }
  return ordering;
}

/** 顺序与日期核验：初始批内不判序号（ADR-119），边界与序号可比场合按倒序拒绝。 */
function evaluateEventOrdering(
  source: EvidenceEventMemberFacts,
  target: EvidenceEventMemberFacts,
): EvidenceEventVerdict {
  // 双方均在初始批：序号无资格判先后，只有正文明确日期能分先后。
  if (source.initialBatch && target.initialBatch) {
    const sourceDate = dateKey(source.eventDate);
    const targetDate = dateKey(target.eventDate);
    if (sourceDate == null || targetDate == null) {
      return { status: "needs_review", statusReason: "EVIDENCE_EVENT_ORDER_MISSING" };
    }
    if (sourceDate > targetDate) {
      return { status: "structurally_valid", statusReason: "EVIDENCE_EVENT_ORDER_BY_DATE" };
    }
    if (sourceDate === targetDate) {
      return { status: "needs_review", statusReason: "EVIDENCE_EVENT_ORDER_UNPROVABLE" };
    }
    return { status: "needs_review", statusReason: "EVIDENCE_EVENT_TIME_CONTRADICTION" };
  }
  // 来源在初始批、目标在后续观察：边界可比，目标严格晚于来源 → 倒序拒绝。
  if (source.initialBatch) {
    return { status: "rejected", statusReason: "EVIDENCE_EVENT_REVERSED_ORDER" };
  }
  // 来源在后续观察、目标在初始批：批次边界可证目标严格更早，序号无须比较。
  if (target.initialBatch) {
    if (datesContradictOrder(source, target)) {
      return { status: "needs_review", statusReason: "EVIDENCE_EVENT_TIME_CONTRADICTION" };
    }
    return { status: "structurally_valid", statusReason: "EVIDENCE_EVENT_ORDER_BY_BATCH_BOUNDARY" };
  }
  // 双方均为后续观察且批次标识相同：同批内序号只是批内行序/扫描顺序，无资格判先后
  // （AC-R24-04），与初始批内同口径——只有正文明确日期能分先后，或等后来另一次观察。
  if (source.batchId != null && target.batchId != null && source.batchId === target.batchId) {
    const sourceDate = dateKey(source.eventDate);
    const targetDate = dateKey(target.eventDate);
    if (sourceDate == null || targetDate == null) {
      return { status: "needs_review", statusReason: "EVIDENCE_EVENT_ORDER_MISSING" };
    }
    if (sourceDate > targetDate) {
      return { status: "structurally_valid", statusReason: "EVIDENCE_EVENT_ORDER_BY_DATE" };
    }
    if (sourceDate === targetDate) {
      return { status: "needs_review", statusReason: "EVIDENCE_EVENT_ORDER_UNPROVABLE" };
    }
    return { status: "needs_review", statusReason: "EVIDENCE_EVENT_TIME_CONTRADICTION" };
  }
  // 跨批后续观察（或无批次事实的既有口径）：序号直接可比。
  if (target.sourceSequence >= source.sourceSequence) {
    return { status: "rejected", statusReason: "EVIDENCE_EVENT_REVERSED_ORDER" };
  }
  if (datesContradictOrder(source, target)) {
    return { status: "needs_review", statusReason: "EVIDENCE_EVENT_TIME_CONTRADICTION" };
  }
  return { status: "structurally_valid", statusReason: "EVIDENCE_EVENT_ORDER_BY_SEQUENCE" };
}

/** 失效级联闭包的输入行：事件编号与前序依赖（depends_on_event_id）。 */
export interface EventDependencyEdge {
  readonly eventId: string;
  readonly dependsOnEventId: string | null;
}

/**
 * 失效级联闭包（ADR-120 失效由程序判定）：直接受影响集合按 depends_on_event_id 的
 * **逆向边**传递——依赖失效事件的所有下游事件一并失效，独立部分不在闭包内（保留并重验）。
 * 前序依赖限同组且禁自指（DDL 外键），闭包必然终止。
 */
export function planEventInvalidationClosure(
  edges: readonly EventDependencyEdge[],
  directlyAffected: ReadonlySet<string>,
): Set<string> {
  const affected = new Set(directlyAffected);
  const dependentsByDependency = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.dependsOnEventId == null) continue;
    const bucket = dependentsByDependency.get(edge.dependsOnEventId);
    if (bucket) bucket.push(edge.eventId);
    else dependentsByDependency.set(edge.dependsOnEventId, [edge.eventId]);
  }
  const queue = [...affected];
  while (queue.length > 0) {
    const current = queue.pop()!;
    for (const dependent of dependentsByDependency.get(current) ?? []) {
      if (!affected.has(dependent)) {
        affected.add(dependent);
        queue.push(dependent);
      }
    }
  }
  return affected;
}
