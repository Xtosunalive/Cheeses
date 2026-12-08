import {
  type Concept,
  type DedupeCandidate,
  type DedupeRef,
  type DedupeScanQuery,
  type DedupeScanResponse,
  type PendingConcept,
  type SearchResponse,
  normalizeTerm,
} from "@cheeses/shared";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import {
  dedupeCandidateFingerprint,
  isRejectedDedupe,
  isShortEnglishTerm,
} from "../../core/normalize.js";
import type { ReadModelStore } from "../../core/read-model.js";
import {
  conceptRefOf,
  domainNamesOf,
  isEligibleConcept,
  pendingDomainIds,
} from "./assist-shared.js";
import type { OrgDirectory } from "./org-directory.js";

/**
 * v3.0 M23 确定性去重候选探测器（VAL-14，纯只读派生投影，零模型调用零写副作用）：
 * - exact_norm：概念名 / 别名与概念名、概念名与候选名 / 草稿别名、候选与候选的规范化等值碰撞；
 *   一方名称已出现在另一方别名集（已被归并吸收）或 retired / invalid 项一律跳过；
 * - fts_neighbor：对每个词元经派生 FTS 检索近邻，仅保留「名称对称包含且不等值」的近邻对
 *   （记 0.6 分弱信号）——摘要级命中噪音过大，不进候选集；FTS 异常时静默降级不影响主信号；
 * - 已被 `decisions.yaml`（kind=dedupe）永久忽略的指纹绝不复现；pending 侧按 ADR-094
 *   作者可见性过滤。
 */

const FTS_NEIGHBOR_SCORE = 0.6;
const FTS_RECALL_LIMIT = 10;

interface SideRef {
  readonly kind: "concept" | "pending";
  readonly id: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly domainIds: readonly string[];
  readonly ownerUserId: string | null;
}

function sideOfConcept(concept: Concept): SideRef {
  return {
    kind: "concept",
    id: concept.id,
    name: concept.name,
    aliases: concept.aliases,
    domainIds: concept.domain_ids,
    ownerUserId: concept.created_by_user_id ?? null,
  };
}

function sideOfPending(pending: PendingConcept, store: ReadModelStore): SideRef {
  return {
    kind: "pending",
    id: pending.pending_key,
    name: pending.name,
    aliases: pending.draft_aliases ?? [],
    domainIds: pendingDomainIds(
      store,
      pending.evidence.map((ev) => ev.document_id),
    ),
    ownerUserId: pending.owner_user_id ?? null,
  };
}

/** 归并吸收判定：y 的名称已存在于 x 的别名集 → 该对已被归并，跳过不再复现。 */
function isAbsorbed(x: SideRef, y: SideRef): boolean {
  const aliasSet = new Set(x.aliases.map(normalizeTerm));
  return aliasSet.has(normalizeTerm(y.name));
}

/** exact_norm 等值碰撞：名称等值，或一方名称命中另一方别名。 */
function isExactNameCollision(a: SideRef, b: SideRef): boolean {
  if (normalizeTerm(a.name) === normalizeTerm(b.name)) return true;
  const aAliases = new Set(a.aliases.map(normalizeTerm));
  const bAliases = new Set(b.aliases.map(normalizeTerm));
  return aAliases.has(normalizeTerm(b.name)) || bAliases.has(normalizeTerm(a.name));
}

function recommendedActionOf(
  leftKind: SideRef["kind"],
  rightKind: SideRef["kind"],
): DedupeCandidate["recommended_action"] {
  const kinds = new Set([leftKind, rightKind]);
  if (kinds.has("concept") && kinds.has("pending")) return "attach_pending_to_concept";
  if (leftKind === "concept" && rightKind === "concept") return "merge_certified_alias";
  return "merge_pending_pair";
}

/** pending 端点 Ref 投影（draft_aliases / draft_summary 为真身；owner 为归属作者）。 */
function pendingRefOf(
  store: ReadModelStore,
  directory: OrgDirectory,
  pending: PendingConcept,
): DedupeRef {
  const domainIds = pendingDomainIds(
    store,
    pending.evidence.map((ev) => ev.document_id),
  );
  return {
    ref_kind: "pending",
    ref_id: pending.pending_key,
    name: pending.name,
    domain_ids: domainIds,
    domain_names: domainNamesOf(store, domainIds),
    aliases: [...(pending.draft_aliases ?? [])],
    summary: pending.draft_summary ?? "",
    owner_user_id: pending.owner_user_id ?? null,
    author_label: directory.displayLabelOf(pending.owner_user_id),
    evidence_count: pending.evidence.length,
    evidence_preview: pending.evidence.slice(0, 3).map((ev) => ({
      document_id: ev.document_id,
      relative_path:
        store.getDocumentById(ev.document_id)?.document.relative_path ?? ev.relative_path,
      locator: ev.locator,
      excerpt: ev.excerpt,
    })),
  };
}

/**
 * 一次扫描的只读上下文（概念 / 可见候选 / 目录快照），由 AssistService 每次扫描构建。
 */
export interface DedupeScanContext {
  readonly store: ReadModelStore;
  readonly directory: OrgDirectory;
  readonly actor?: ActorFilter;
}

function buildCandidates(context: DedupeScanContext): DedupeCandidate[] {
  const { store, directory, actor } = context;
  const concepts = [...store.conceptsById.values()]
    .map((record) => record.concept)
    .filter(isEligibleConcept)
    .sort((a, b) => a.id.localeCompare(b.id));
  // pending 侧作者可见性由 store 投影统一过滤（ADR-094，与候选列表同口径）。
  const pendings = store
    .listPendingConcepts(actor)
    .slice()
    .sort((a, b) => a.pending_key.localeCompare(b.pending_key));

  const sideByEntity = new Map<string, SideRef>();
  const conceptById = new Map<string, Concept>();
  const pendingByKey = new Map<string, PendingConcept>();
  for (const concept of concepts) {
    sideByEntity.set(`concept:${concept.id}`, sideOfConcept(concept));
    conceptById.set(concept.id, concept);
  }
  for (const pending of pendings) {
    sideByEntity.set(`pending:${pending.pending_key}`, sideOfPending(pending, store));
    pendingByKey.set(pending.pending_key, pending);
  }
  const refOf = (side: SideRef): DedupeRef =>
    side.kind === "concept"
      ? conceptRefOf(store, directory, conceptById.get(side.id)!, actor)
      : pendingRefOf(store, directory, pendingByKey.get(side.id)!);

  const sides = [...sideByEntity.values()];
  const byFingerprint = new Map<string, DedupeCandidate>();
  const recordCandidate = (
    left: SideRef,
    right: SideRef,
    matchReason: DedupeCandidate["match_reason"],
    score: number,
  ) => {
    const fingerprint = dedupeCandidateFingerprint(
      { ref_kind: left.kind, ref_id: left.id },
      { ref_kind: right.kind, ref_id: right.id },
    );
    const existing = byFingerprint.get(fingerprint);
    // 同指纹保留强信号：exact_norm(1) 优先于 fts_neighbor(0.6)。
    if (existing && existing.match_reason === "exact_norm") return;
    const ambiguityReasons: DedupeCandidate["ambiguity_reasons"] = [];
    if (isShortEnglishTerm(left.name) || isShortEnglishTerm(right.name)) {
      ambiguityReasons.push("short_english_term");
    }
    const crossDomain =
      left.domainIds.length > 0 &&
      right.domainIds.length > 0 &&
      left.domainIds.every((id) => !right.domainIds.includes(id));
    if (crossDomain) ambiguityReasons.push("cross_domain");
    const crossAuthor =
      left.ownerUserId !== null &&
      right.ownerUserId !== null &&
      left.ownerUserId !== right.ownerUserId;
    byFingerprint.set(fingerprint, {
      fingerprint,
      left_ref: refOf(left),
      right_ref: refOf(right),
      match_reason: matchReason,
      score,
      ambiguous: ambiguityReasons.length > 0,
      ambiguity_reasons: ambiguityReasons,
      cross_author: crossAuthor,
      cross_domain: crossDomain,
      recommended_action: recommendedActionOf(left.kind, right.kind),
      requires_steward_approval: crossAuthor || crossDomain,
    });
  };

  // --- Pass 1: exact_norm（两两等值碰撞；本地库量级可控，按 id 序保证确定性） ---
  for (let i = 0; i < sides.length; i++) {
    for (let j = i + 1; j < sides.length; j++) {
      const a = sides[i] as SideRef;
      const b = sides[j] as SideRef;
      if (a.kind === b.kind && a.id === b.id) continue; // 同实体跳过
      if (isAbsorbed(a, b) || isAbsorbed(b, a)) continue; // 已归并吸收跳过
      if (isExactNameCollision(a, b)) recordCandidate(a, b, "exact_norm", 1);
    }
  }

  // --- Pass 2: fts_neighbor（派生 FTS 召回近邻；仅保留名称对称包含的近邻对） ---
  const queriedTerms = new Set<string>();
  for (const side of sides) {
    const term = normalizeTerm(side.name);
    if (term.length === 0 || queriedTerms.has(term)) continue;
    queriedTerms.add(term);
    let response: SearchResponse;
    try {
      response = store.search({ q: side.name, limit: FTS_RECALL_LIMIT }, actor);
    } catch {
      continue; // FTS 派生层异常时降级跳过该词元（绝不影响 exact_norm 主信号）
    }
    for (const hit of response.concepts) {
      const hitKey = hit.certification === "pending" ? `pending:${hit.id}` : `concept:${hit.id}`;
      if (hitKey === `${side.kind}:${side.id}`) continue; // 命中自身跳过
      const counterpart = sideByEntity.get(hitKey);
      if (!counterpart) continue;
      const aNorm = normalizeTerm(side.name);
      const bNorm = normalizeTerm(counterpart.name);
      if (aNorm === bNorm) continue; // 等值归 exact_norm 主信号
      if (isAbsorbed(side, counterpart) || isAbsorbed(counterpart, side)) continue;
      if (!bNorm.includes(aNorm) && !aNorm.includes(bNorm)) continue; // 仅保留包含关系近邻
      recordCandidate(side, counterpart, "fts_neighbor", FTS_NEIGHBOR_SCORE);
    }
  }

  return [...byFingerprint.values()].sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
}

/**
 * 执行一次去重候选扫描（纯只读；ignored 指纹与 domain_id 过滤在出口统一收敛）。
 */
export function scanDedupeCandidates(
  context: DedupeScanContext,
  query: DedupeScanQuery,
): DedupeScanResponse {
  const decisions = context.store.getDecisions();
  const items = buildCandidates(context).filter((candidate) => {
    if (isRejectedDedupe(decisions, candidate.fingerprint)) return false;
    if (query.domain_id) {
      const hit =
        candidate.left_ref.domain_ids.includes(query.domain_id) ||
        candidate.right_ref.domain_ids.includes(query.domain_id);
      if (!hit) return false;
    }
    return true;
  });
  return {
    items,
    total: items.length,
    ambiguous_count: items.filter((item) => item.ambiguous).length,
    scanned_at: new Date().toISOString(),
  };
}
