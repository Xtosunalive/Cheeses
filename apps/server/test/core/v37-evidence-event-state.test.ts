import { describe, expect, it } from "vitest";
import {
  type EvidenceEventMemberFacts,
  evaluateEvidenceEventCandidate,
  planEventInvalidationClosure,
} from "../../src/core/collab-evidence-event-state.js";

/**
 * v3.7 W4 F3 事件候选程序状态机全路径回归（UI-R24-03 / AC-R24-03 / AC-R24-04 / ADR-119）：
 * - rejected：未注册类型、缺成对 target、自指、重复、倒序（序号与批次边界可比场合）；
 * - needs_review：缺序（初始批无日期不可比）、同日不明、时间矛盾（日期与序/边界矛盾）；
 * - structurally_valid：observed 基线、序号可比、批内正文日期、批次边界；
 * - 初始批内序号不判先后（批内行序、文件名、扫描顺序、修改时间一律不作为输入——
 *   状态机入参只有序号、初始批标识与正文日期，结构上无法充当更正依据）；
 *   同批后续观察同口径（批次标识相同时序号无资格，两支说法并存待核对，AC-R24-04）；
 * - 归属不唯一（目标 ≥2 条库级存活先前一对）→ TARGET_AMBIGUOUS 明确待核，不盲选绑定；
 * - 复验（retested）与其他类型同一核验口径，无任何升级特权；
 * - 失效级联闭包：依赖失效事件精确撤下游，独立部分不在闭包内。
 */

function member(
  evidenceId: string,
  sourceSequence: number,
  initialBatch: boolean,
  eventDate: string | null = null,
  batchId?: string,
): EvidenceEventMemberFacts {
  return batchId == null
    ? { evidenceId, sourceSequence, initialBatch, eventDate }
    : { evidenceId, sourceSequence, initialBatch, batchId, eventDate };
}

function evaluate(
  eventType: string,
  source: EvidenceEventMemberFacts,
  target: EvidenceEventMemberFacts | null,
  duplicateOfEventId: string | null = null,
  targetPriorPairCount?: number,
  targetPriorPairBindable?: boolean,
) {
  return evaluateEvidenceEventCandidate({
    eventType,
    source,
    target,
    duplicateOfEventId,
    targetPriorPairCount,
    targetPriorPairBindable,
  });
}

describe("core/collab-evidence-event-state（程序状态机）", () => {
  it("observed 基线 → structurally_valid；未注册类型与缺成对 target → rejected", () => {
    const a = member("a", 1, true);
    expect(evaluate("observed", a, null)).toEqual({
      status: "structurally_valid",
      statusReason: "EVIDENCE_EVENT_BASELINE_OBSERVED",
    });
    expect(evaluate("haha", a, null)).toEqual({
      status: "rejected",
      statusReason: "EVIDENCE_EVENT_TYPE_UNREGISTERED",
    });
    expect(evaluate("corrected", a, null)).toEqual({
      status: "rejected",
      statusReason: "EVIDENCE_EVENT_TARGET_REQUIRED",
    });
    expect(evaluate("supplemented", a, member("a", 2, false))).toEqual({
      status: "rejected",
      statusReason: "EVIDENCE_EVENT_SELF_REFERENCE",
    });
  });

  it("重复（同一来源+类型+目标已有存活事件）→ rejected 且机器原因可追溯", () => {
    const a = member("a", 1, true);
    const b = member("b", 2, true);
    expect(evaluate("corrected", b, a, "ee_1")).toEqual({
      status: "rejected",
      statusReason: "EVIDENCE_EVENT_DUPLICATE:ee_1",
    });
    // observed 同样受重复约束（同一来源的基线只记一次）
    expect(evaluate("observed", a, null, "ee_0")).toEqual({
      status: "rejected",
      statusReason: "EVIDENCE_EVENT_DUPLICATE:ee_0",
    });
  });

  it("倒序（双方后续观察，target 不早于 source）→ rejected；target 更早 → structurally_valid", () => {
    const later = member("a", 5, false);
    const earlier = member("b", 2, false);
    expect(evaluate("corrected", earlier, later)).toEqual({
      status: "rejected",
      statusReason: "EVIDENCE_EVENT_REVERSED_ORDER",
    });
    // 同序号同样不早于（不可证明更早）
    expect(evaluate("corrected", earlier, member("c", 2, false))).toEqual({
      status: "rejected",
      statusReason: "EVIDENCE_EVENT_REVERSED_ORDER",
    });
    expect(evaluate("corrected", later, earlier)).toEqual({
      status: "structurally_valid",
      statusReason: "EVIDENCE_EVENT_ORDER_BY_SEQUENCE",
    });
  });

  it("初始批内序号不判先后（AC-R24-04）：无日期一律缺序待核对，两种说法并存", () => {
    const first = member("a", 1, true);
    const second = member("b", 2, true);
    // 批内序号无资格：先后方向与类型均不影响结论
    for (const eventType of ["corrected", "supplemented", "retested", "conflicted"]) {
      expect(evaluate(eventType, second, first)).toEqual({
        status: "needs_review",
        statusReason: "EVIDENCE_EVENT_ORDER_MISSING",
      });
      expect(evaluate(eventType, first, second)).toEqual({
        status: "needs_review",
        statusReason: "EVIDENCE_EVENT_ORDER_MISSING",
      });
    }
    // 缺一方日期同样不可比
    expect(evaluate("corrected", member("b", 2, true, "2026-01-02"), first)).toEqual({
      status: "needs_review",
      statusReason: "EVIDENCE_EVENT_ORDER_MISSING",
    });
  });

  it("批内只有正文明确日期能分先后：日期可证 → valid；同日不明 / 日期矛盾 → 待核对", () => {
    const a = member("a", 1, true, "2026-01-01");
    const b = member("b", 2, true, "2026-01-05");
    expect(evaluate("corrected", b, a)).toEqual({
      status: "structurally_valid",
      statusReason: "EVIDENCE_EVENT_ORDER_BY_DATE",
    });
    expect(evaluate("corrected", member("b", 2, true, "2026-01-01"), a)).toEqual({
      status: "needs_review",
      statusReason: "EVIDENCE_EVENT_ORDER_UNPROVABLE",
    });
    expect(evaluate("corrected", member("b", 2, true, "2025-12-01"), a)).toEqual({
      status: "needs_review",
      statusReason: "EVIDENCE_EVENT_TIME_CONTRADICTION",
    });
  });

  it("批次边界可比：初始批严格早于后续观察；跨边界倒序 rejected、正向 valid", () => {
    const initial = member("a", 1, true);
    const laterScan = member("b", 9, false);
    expect(evaluate("corrected", initial, laterScan)).toEqual({
      status: "rejected",
      statusReason: "EVIDENCE_EVENT_REVERSED_ORDER",
    });
    expect(evaluate("corrected", laterScan, initial)).toEqual({
      status: "structurally_valid",
      statusReason: "EVIDENCE_EVENT_ORDER_BY_BATCH_BOUNDARY",
    });
    // 边界正向但日期矛盾（目标日期晚于来源）→ 待核对
    expect(
      evaluate(
        "corrected",
        member("b", 9, false, "2026-01-01"),
        member("a", 1, true, "2026-06-01"),
      ),
    ).toEqual({ status: "needs_review", statusReason: "EVIDENCE_EVENT_TIME_CONTRADICTION" });
  });

  it("序号可比场合日期矛盾 → needs_review（时间矛盾不直接拒绝）", () => {
    const later = member("a", 5, false, "2026-01-01");
    const earlier = member("b", 2, false, "2026-03-01");
    expect(evaluate("corrected", later, earlier)).toEqual({
      status: "needs_review",
      statusReason: "EVIDENCE_EVENT_TIME_CONTRADICTION",
    });
  });

  it("同批后续观察序号不判先后（AC-R24-04）：两支说法并存待核对，绝不以序号定向", () => {
    // 同一次扫描加入的无日期 C、D（batch_id 相同、initial_batch=0）：交换文件顺序后
    // 两支的 D→C 说法都必须待核对——序号只是批内行序/扫描顺序，不是更正依据。
    const c = member("c", 7, false, null, "scan-2");
    const d = member("d", 9, false, null, "scan-2");
    expect(evaluate("corrected", d, c)).toEqual({
      status: "needs_review",
      statusReason: "EVIDENCE_EVENT_ORDER_MISSING",
    });
    expect(evaluate("corrected", c, d)).toEqual({
      status: "needs_review",
      statusReason: "EVIDENCE_EVENT_ORDER_MISSING",
    });
    for (const eventType of ["supplemented", "retested", "conflicted"]) {
      expect(evaluate(eventType, d, c).statusReason).toBe("EVIDENCE_EVENT_ORDER_MISSING");
    }
    // 同批只有正文明确日期能分先后：可证 → valid；同日 → 待核；矛盾 → 待核。
    const cDated = member("c", 7, false, "2026-03-01", "scan-2");
    const dDated = member("d", 9, false, "2026-04-01", "scan-2");
    expect(evaluate("corrected", dDated, cDated)).toEqual({
      status: "structurally_valid",
      statusReason: "EVIDENCE_EVENT_ORDER_BY_DATE",
    });
    expect(evaluate("corrected", member("d", 9, false, "2026-03-01", "scan-2"), cDated)).toEqual({
      status: "needs_review",
      statusReason: "EVIDENCE_EVENT_ORDER_UNPROVABLE",
    });
    expect(evaluate("corrected", member("d", 9, false, "2026-02-01", "scan-2"), cDated)).toEqual({
      status: "needs_review",
      statusReason: "EVIDENCE_EVENT_TIME_CONTRADICTION",
    });
  });

  it("跨批后续观察仍按序号可比：批次事实不同不作同批处理", () => {
    const earlierScan = member("c", 7, false, null, "scan-1");
    const laterScan = member("d", 9, false, null, "scan-2");
    expect(evaluate("corrected", laterScan, earlierScan)).toEqual({
      status: "structurally_valid",
      statusReason: "EVIDENCE_EVENT_ORDER_BY_SEQUENCE",
    });
    expect(evaluate("corrected", earlierScan, laterScan)).toEqual({
      status: "rejected",
      statusReason: "EVIDENCE_EVENT_REVERSED_ORDER",
    });
  });

  it("归属不唯一（目标 ≥2 条存活先前一对）→ needs_review 明确待核；倒序等结构硬伤仍拒绝", () => {
    // D 修正 C：库里 C→A、C→B 均存活可追溯，无法唯一确定修正哪一对 → 保留原句明确待核。
    const c = member("c", 5, false, null, "scan-1");
    const d = member("d", 9, false, null, "scan-2");
    expect(evaluate("corrected", d, c, null, 2)).toEqual({
      status: "needs_review",
      statusReason: "EVIDENCE_EVENT_TARGET_AMBIGUOUS",
    });
    // 归属不唯一但顺序缺证：同样以 TARGET_AMBIGUOUS 明确待核（比「先后不明」更具体）。
    expect(evaluate("corrected", member("d", 9, true), member("c", 5, true), null, 2)).toEqual({
      status: "needs_review",
      statusReason: "EVIDENCE_EVENT_TARGET_AMBIGUOUS",
    });
    // 结构硬伤优先：倒序（target 不早于 source）拒绝，绝不降级成「待人工」。
    expect(evaluate("corrected", c, d, null, 2)).toEqual({
      status: "rejected",
      statusReason: "EVIDENCE_EVENT_REVERSED_ORDER",
    });
    // 唯一前序（1 条）不触发归属待核，按顺序口径正常核验。
    expect(evaluate("corrected", d, c, null, 1)).toEqual({
      status: "structurally_valid",
      statusReason: "EVIDENCE_EVENT_ORDER_BY_SEQUENCE",
    });
    // 未提供归属事实（缺省）保持既有口径。
    expect(evaluate("corrected", d, c)).toEqual({
      status: "structurally_valid",
      statusReason: "EVIDENCE_EVENT_ORDER_BY_SEQUENCE",
    });
  });

  it("唯一前序不可绑定（跨组，depends_on 同组外键）→ TARGET_UNBINDABLE 明确待核；缺省可绑定保持既有口径", () => {
    // 跨组唯一前序：依赖无法确定，与多目标同口径保守明确待核，绝不当作无依赖已定事件。
    const c = member("c", 5, false, null, "scan-1");
    const d = member("d", 9, false, null, "scan-2");
    expect(evaluate("corrected", d, c, null, 1, false)).toEqual({
      status: "needs_review",
      statusReason: "EVIDENCE_EVENT_TARGET_UNBINDABLE",
    });
    // 唯一且可绑定（恰一条且在本组）：按顺序口径正常核验（birth 侧自动接 depends_on）。
    expect(evaluate("corrected", d, c, null, 1, true)).toEqual({
      status: "structurally_valid",
      statusReason: "EVIDENCE_EVENT_ORDER_BY_SEQUENCE",
    });
    // 结构硬伤仍优先于待核；缺省（未传 bindable）保持既有用例零变化。
    expect(evaluate("corrected", c, d, null, 1, false)).toEqual({
      status: "rejected",
      statusReason: "EVIDENCE_EVENT_REVERSED_ORDER",
    });
    expect(evaluate("corrected", d, c, null, 1)).toEqual({
      status: "structurally_valid",
      statusReason: "EVIDENCE_EVENT_ORDER_BY_SEQUENCE",
    });
  });

  it("复验（retested）无升级特权：与其他类型同一核验口径，不倒推历史观察成立", () => {
    const a = member("a", 1, true);
    const b = member("b", 2, true);
    // 复验在初始批内无日期 → 同样待核对（不得自称可证明先后）
    expect(evaluate("retested", b, a)).toEqual({
      status: "needs_review",
      statusReason: "EVIDENCE_EVENT_ORDER_MISSING",
    });
    // 复验倒序同样拒绝
    expect(evaluate("retested", member("a", 1, true), member("b", 9, false))).toEqual({
      status: "rejected",
      statusReason: "EVIDENCE_EVENT_REVERSED_ORDER",
    });
    // 复验可证时同样只表可追溯
    expect(evaluate("retested", member("b", 9, false), a)).toEqual({
      status: "structurally_valid",
      statusReason: "EVIDENCE_EVENT_ORDER_BY_BATCH_BOUNDARY",
    });
  });

  it("失效级联闭包：依赖失效对的下游精确撤下，独立部分保留", () => {
    // C→A（直接失效）；D→C 依赖 C→A；E→B 独立；F 依赖 E→B
    const edges = [
      { eventId: "e-ca", dependsOnEventId: null },
      { eventId: "e-dc", dependsOnEventId: "e-ca" },
      { eventId: "e-eb", dependsOnEventId: null },
      { eventId: "e-f", dependsOnEventId: "e-eb" },
    ];
    const closure = planEventInvalidationClosure(edges, new Set(["e-ca"]));
    expect(closure.has("e-ca")).toBe(true);
    expect(closure.has("e-dc")).toBe(true);
    expect(closure.has("e-eb")).toBe(false);
    expect(closure.has("e-f")).toBe(false);
    // 传递链：C→A 失效 → D→C →（若另有依赖 D→C 的 G）一并撤下
    const chained = planEventInvalidationClosure(
      [...edges, { eventId: "e-g", dependsOnEventId: "e-dc" }],
      new Set(["e-ca"]),
    );
    expect(chained.has("e-g")).toBe(true);
    expect(planEventInvalidationClosure(edges, new Set())).toEqual(new Set());
  });
});
