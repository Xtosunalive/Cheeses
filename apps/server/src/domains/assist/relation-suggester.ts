import {
  type Concept,
  type CooccurrenceScore,
  type Relation,
  type RelationSuggestion,
  type RelationSuggestionsQuery,
  type RelationSuggestionsResponse,
  type TopologyScore,
  type WindowCooccurrenceHit,
  type WindowCooccurrenceScore,
  normalizeTerm,
} from "@cheeses/shared";
import { type ActorFilter, canActorSeeAuthor } from "../../core/member-source-dirs.js";
import {
  isRejectedRelationSuggestion,
  relationSuggestionFingerprint,
} from "../../core/normalize.js";
import { resolveConceptEffectiveDomainIds } from "../../core/read-model-projections.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import { domainNamesOf, isEligibleConcept, normalizedTermSet } from "./assist-shared.js";
import type { OrgDirectory } from "./org-directory.js";

/**
 * v3.0 M23 确定性建图建议器（双路隔离，纯只读派生，零模型调用零写副作用）：
 * - 文档共现分（独立信号）：概念证据文档 ∪ 双链指名文档的交集计数；
 * - 行窗口共现（v3.1 M25，ADR-104 / VAL-15，正交细粒度依据）：仅取 concept.evidence[] 的
 *   `L{n}` 行定位，|Δline| ≤ WINDOW_LINES 的命中对记窗口信号；只作 `window_cooccurrence`
 *   展示与行号下钻，**绝不并入 combined_score**（公式 0.5×共现 + 0.5×拓扑 严格不变）；
 *   无行号 / 异常 locator 安全降级——不参与行窗口计分，文档级共现原样保留；
 * - 图拓扑分（严格独立信号集 = 仅已确认 active 显式边）：无向共同邻居 + Adamic-Adar
 *   （deg≥2 邻居，Σ 1/ln(deg)），score = common>0 ? min(1, common/4 + aa/10) : 0；
 * - combined_score = 0.5 * 共现 + 0.5 * 拓扑，>0 才保留，降序截断 limit（默认 50）。
 */

const COOC_SCORE_DOC_CAP = 5;
const COOC_SHARED_DOCS_PREVIEW = 3;
const TOPO_COMMON_CAP = 4;
const TOPO_AA_CAP = 10;
const COMBINED_WEIGHT = 0.5;
/** 行窗口阈值（ADR-104）：两证据行号差 ≤ 10 视为同窗口共现。 */
const WINDOW_LINES = 10;
/** 窗口共现分母（与文档级 COOC_SCORE_DOC_CAP 同量级；仅展示用，不进 combined_score）。 */
const WINDOW_COOC_CAP = 5;
const WINDOW_HITS_PREVIEW = 3;

/** 概念证据的行命中（v3.1 行窗口共现唯一信号源）。 */
interface LineHit {
  readonly line: number;
  readonly locator: string;
  readonly excerpt: string;
}

/** 一次扫描的只读上下文（概念 / 已确认边 / 目录快照），由 AssistService 每次扫描构建。 */
export interface RelationScanContext {
  readonly store: ReadModelStore;
  readonly directory: OrgDirectory;
  readonly actor?: ActorFilter;
}

interface RelationScanIndex {
  readonly concepts: Concept[];
  readonly confirmedEdges: Relation[];
  /** 无向邻接（仅已确认 active 边；拓扑分唯一信号集）。 */
  readonly adjacency: Map<string, Set<string>>;
  /** 规范词 → 引用文档集（双链指名 + 证据，共现分唯一信号集）。 */
  readonly termDocIndex: Map<string, Set<string>>;
  /** 概念 id → 文档 id → 有序（行号升序）行命中数组（仅 concept.evidence[]，行窗口唯一信号源）。 */
  readonly lineHitIndex: Map<string, Map<string, LineHit[]>>;
  readonly docById: Map<string, RuntimeDocument>;
}

function buildConfirmedAdjacency(edges: readonly Relation[]): Map<string, Set<string>> {
  const adjacency = new Map<string, Set<string>>();
  for (const rel of edges) {
    if (!adjacency.has(rel.source_id)) adjacency.set(rel.source_id, new Set());
    if (!adjacency.has(rel.target_id)) adjacency.set(rel.target_id, new Set());
    adjacency.get(rel.source_id)!.add(rel.target_id);
    adjacency.get(rel.target_id)!.add(rel.source_id);
  }
  return adjacency;
}

/** 规范词 → 文档集索引（双链 target 指名命中概念名 / 别名，∪ 证据引用文档）。 */
function buildTermDocIndex(
  store: ReadModelStore,
  concepts: readonly Concept[],
): Map<string, Set<string>> {
  const termDocs = new Map<string, Set<string>>();
  const addTerm = (term: string, docId: string | null) => {
    if (term.length === 0) return;
    if (!termDocs.has(term)) termDocs.set(term, new Set());
    if (docId) termDocs.get(term)!.add(docId);
  };
  for (const concept of concepts) {
    const terms = normalizedTermSet(concept.name, concept.aliases);
    for (const term of terms) addTerm(term, null);
    for (const ev of concept.evidence) {
      for (const term of terms) addTerm(term, ev.document_id);
    }
  }
  for (const doc of store.documentsById.values()) {
    for (const wikilink of doc.wikilinks) {
      const term = normalizeTerm(wikilink.target);
      if (!termDocs.has(term)) continue;
      termDocs.get(term)!.add(doc.document.id);
    }
  }
  return termDocs;
}

/** 从证据 locator 解析行号（`/^L?(\d+)$/i`）；无行号 / 异常 locator 返回 null 安全降级。 */
function lineNumberOf(locator: string): number | null {
  const m = /^L?(\d+)$/i.exec(locator.trim());
  if (!m) return null;
  const line = Number.parseInt(m[1]!, 10);
  return Number.isFinite(line) && line >= 1 ? line : null;
}

/** 概念 → 文档 → 有序行命中索引（无行号证据不参与；每文档行号升序保证确定性）。 */
function buildLineHitIndex(concepts: readonly Concept[]): Map<string, Map<string, LineHit[]>> {
  const index = new Map<string, Map<string, LineHit[]>>();
  for (const concept of concepts) {
    const byDoc = new Map<string, LineHit[]>();
    for (const ev of concept.evidence) {
      const line = lineNumberOf(ev.locator);
      if (line === null) continue;
      const hits = byDoc.get(ev.document_id);
      const hit: LineHit = { line, locator: ev.locator, excerpt: ev.excerpt };
      if (hits) hits.push(hit);
      else byDoc.set(ev.document_id, [hit]);
    }
    for (const hits of byDoc.values()) hits.sort((a, b) => a.line - b.line);
    if (byDoc.size > 0) index.set(concept.id, byDoc);
  }
  return index;
}

function buildRelationScanIndex(context: RelationScanContext): RelationScanIndex {
  const { store } = context;
  const concepts = [...store.conceptsById.values()]
    .map((record) => record.concept)
    .filter(isEligibleConcept)
    .sort((a, b) => a.id.localeCompare(b.id));
  // 拓扑信号集严格取已确认 + active 显式边（certified 关系唯一真身 relations.yaml 投影）。
  const confirmedEdges = store
    .listRelations()
    .filter((rel) => rel.certification === "certified" && rel.lifecycle === "active");
  const docById = new Map<string, RuntimeDocument>();
  for (const [id, doc] of store.documentsById) docById.set(id, doc);
  return {
    concepts,
    confirmedEdges,
    adjacency: buildConfirmedAdjacency(confirmedEdges),
    termDocIndex: buildTermDocIndex(store, concepts),
    lineHitIndex: buildLineHitIndex(concepts),
    docById,
  };
}

function docsMentioningConcept(index: RelationScanIndex, concept: Concept): Set<string> {
  const docs = new Set<string>();
  for (const term of normalizedTermSet(concept.name, concept.aliases)) {
    for (const docId of index.termDocIndex.get(term) ?? []) docs.add(docId);
  }
  return docs;
}

function cooccurrenceOf(
  index: RelationScanIndex,
  source: Concept,
  target: Concept,
  actor?: ActorFilter,
): CooccurrenceScore {
  const sourceDocs = docsMentioningConcept(index, source);
  const targetDocs = docsMentioningConcept(index, target);
  const sharedIds = [...sourceDocs].filter((id) => targetDocs.has(id));
  const sharedDocs = sharedIds
    .map((id) => index.docById.get(id))
    .filter((doc): doc is RuntimeDocument => Boolean(doc))
    .map((doc) => ({
      document_id: doc.document.id,
      // ADR-094：他人私有文档路径脱敏置空，保留文档标题用于只读共现摘要
      relative_path: canActorSeeAuthor(actor, doc.document.author_user_id)
        ? doc.document.relative_path
        : "",
      title: doc.document.title,
    }))
    .sort((a, b) =>
      (a.relative_path || a.title || a.document_id).localeCompare(
        b.relative_path || b.title || b.document_id,
      ),
    )
    .slice(0, COOC_SHARED_DOCS_PREVIEW);
  return {
    score: sharedIds.length > 0 ? Math.min(1, sharedIds.length / COOC_SCORE_DOC_CAP) : 0,
    shared_doc_count: sharedIds.length,
    shared_docs: sharedDocs,
  };
}

/**
 * v3.1 M25 行窗口共现（正交细粒度依据，绝不并入 combined_score）：对共享文档统计
 * |Δline| ≤ WINDOW_LINES 的命中对；每文档取确定性代表对（|Δ| 最小，并列取行号小者）。
 * `shared_window_count === 0` 时整个字段省略（undefined）；`relative_path` 按 ADR-094
 * `canActorSeeAuthor` 脱敏（与 shared_docs 同规则）。
 */
function windowCooccurrenceOf(
  index: RelationScanIndex,
  source: Concept,
  target: Concept,
  actor?: ActorFilter,
): WindowCooccurrenceScore | undefined {
  const sourceDocs = index.lineHitIndex.get(source.id);
  const targetDocs = index.lineHitIndex.get(target.id);
  if (!sourceDocs || !targetDocs) return undefined;
  let sharedWindowCount = 0;
  const representativeHits: WindowCooccurrenceHit[] = [];
  for (const [docId, sourceHits] of sourceDocs) {
    const targetHits = targetDocs.get(docId);
    if (!targetHits) continue;
    let best: { delta: number; hit: LineHit } | null = null;
    for (const a of sourceHits) {
      for (const b of targetHits) {
        const delta = Math.abs(a.line - b.line);
        if (delta > WINDOW_LINES) continue;
        sharedWindowCount += 1;
        const hit = a.line <= b.line ? a : b;
        if (!best || delta < best.delta || (delta === best.delta && hit.line < best.hit.line)) {
          best = { delta, hit };
        }
      }
    }
    if (!best) continue;
    const doc = index.docById.get(docId);
    if (!doc) continue; // 文档已不在投影（理论不可达）：不猜数据，跳过该文档代表命中
    representativeHits.push({
      document_id: docId,
      // ADR-094：他人私有文档路径脱敏置空，保留文档标题与命中行摘录用于只读下钻
      relative_path: canActorSeeAuthor(actor, doc.document.author_user_id)
        ? doc.document.relative_path
        : "",
      title: doc.document.title,
      line: best.hit.line,
      locator: best.hit.locator,
      excerpt: best.hit.excerpt,
    });
  }
  if (sharedWindowCount === 0) return undefined;
  representativeHits.sort(
    (a, b) =>
      (a.relative_path || a.title || a.document_id).localeCompare(
        b.relative_path || b.title || b.document_id,
      ) || a.line - b.line,
  );
  return {
    score: Math.min(1, sharedWindowCount / WINDOW_COOC_CAP),
    shared_window_count: sharedWindowCount,
    hits: representativeHits.slice(0, WINDOW_HITS_PREVIEW),
  };
}

/** 拓扑分：共同邻居 + Adamic-Adar（确定性公式，见文件头注释）。 */
function topologyOf(index: RelationScanIndex, sourceId: string, targetId: string): TopologyScore {
  const sourceNeighbors = index.adjacency.get(sourceId) ?? new Set<string>();
  const targetNeighbors = index.adjacency.get(targetId) ?? new Set<string>();
  const common = [...sourceNeighbors].filter((id) => targetNeighbors.has(id)).sort();
  let adamicAdar = 0;
  for (const neighborId of common) {
    const deg = index.adjacency.get(neighborId)?.size ?? 0;
    if (deg >= 2) adamicAdar += 1 / Math.log(deg);
  }
  return {
    score:
      common.length > 0
        ? Math.min(1, common.length / TOPO_COMMON_CAP + adamicAdar / TOPO_AA_CAP)
        : 0,
    common_neighbor_count: common.length,
    common_neighbor_names: common
      .map((id) => index.concepts.find((concept) => concept.id === id)?.name ?? "")
      .filter((name) => name.length > 0),
    adamic_adar: Math.round(adamicAdar * 1000) / 1000,
  };
}

function endpointOf(
  store: ReadModelStore,
  directory: OrgDirectory,
  concept: Concept,
): RelationSuggestion["source"] {
  // 有效域成员与知识域树同口径（显式 domain_ids ∪ match_tags 标签命中，#55 复测纠偏）
  const effectiveDomainIds = resolveConceptEffectiveDomainIds(concept, store.getOntology().domains);
  return {
    concept_id: concept.id,
    name: concept.name,
    domain_ids: effectiveDomainIds,
    domain_names: domainNamesOf(store, effectiveDomainIds),
    owner_user_id: concept.created_by_user_id ?? null,
    author_label: directory.displayLabelOf(concept.created_by_user_id),
  };
}

function rationaleDraft(cooccurrence: CooccurrenceScore, topology: TopologyScore): string {
  const parts: string[] = [];
  if (cooccurrence.shared_doc_count > 0) {
    parts.push(`两概念在 ${cooccurrence.shared_doc_count} 篇文档共同出现`);
  }
  if (topology.common_neighbor_count > 0) {
    parts.push(`存在 ${topology.common_neighbor_count} 个已确认共同邻居`);
  }
  return parts.length > 0 ? `${parts.join("，")}。` : "两概念存在弱关联信号。";
}

export function scanRelationSuggestions(
  context: RelationScanContext,
  query: RelationSuggestionsQuery,
): RelationSuggestionsResponse {
  const { store, directory } = context;
  const index = buildRelationScanIndex(context);
  const ontology = store.getOntology();
  const allowedDefs = ontology.relation_types.filter((def) => def.ai_candidate !== false);
  const allowedKeys = allowedDefs.map((def) => def.key);
  const recommendedType = allowedKeys.includes("RELATED_TO")
    ? "RELATED_TO"
    : (allowedKeys[0] ?? "RELATED_TO");
  const existingPairKeys = new Set<string>();
  for (const rel of index.confirmedEdges) {
    existingPairKeys.add(`${rel.source_id}|${rel.target_id}`);
    existingPairKeys.add(`${rel.target_id}|${rel.source_id}`);
  }
  const decisions = store.getDecisions();

  const items: RelationSuggestion[] = [];
  const { concepts } = index;
  for (let i = 0; i < concepts.length; i++) {
    for (let j = i + 1; j < concepts.length; j++) {
      const source = concepts[i] as Concept;
      const target = concepts[j] as Concept;
      if (existingPairKeys.has(`${source.id}|${target.id}`)) continue; // 已有任意方向确认边跳过
      if (isRejectedRelationSuggestion(decisions, source.id, recommendedType, target.id)) continue;
      const cooccurrence = cooccurrenceOf(index, source, target, context.actor);
      // v3.1 M25：行窗口共现仅作展示依据（正交铁律——combined_score 公式严格不变）
      const windowCooccurrence = windowCooccurrenceOf(index, source, target, context.actor);
      const topology = topologyOf(index, source.id, target.id);
      const combinedScore = COMBINED_WEIGHT * (cooccurrence.score + topology.score);
      if (combinedScore <= 0) continue;
      const crossDomain =
        source.domain_ids.length > 0 &&
        target.domain_ids.length > 0 &&
        source.domain_ids.every((id) => !target.domain_ids.includes(id));
      const crossAuthor =
        source.created_by_user_id != null &&
        target.created_by_user_id != null &&
        source.created_by_user_id !== target.created_by_user_id;
      items.push({
        fingerprint: relationSuggestionFingerprint(source.id, recommendedType, target.id),
        source: endpointOf(store, directory, source),
        target: endpointOf(store, directory, target),
        recommended_relation_type: recommendedType,
        allowed_relation_types: allowedKeys,
        cooccurrence,
        ...(windowCooccurrence !== undefined ? { window_cooccurrence: windowCooccurrence } : {}),
        topology,
        combined_score: Math.round(combinedScore * 1000) / 1000,
        rationale_draft: rationaleDraft(cooccurrence, topology),
        cross_author: crossAuthor,
        cross_domain: crossDomain,
        requires_steward_approval: crossAuthor || crossDomain,
      });
    }
  }
  items.sort(
    (a, b) => b.combined_score - a.combined_score || a.fingerprint.localeCompare(b.fingerprint),
  );
  // 域工作区剪枝（与 dedupe-detector 同口径）：任一端点命中目标域即保留，先剪枝再截断
  const scopeDomainId = query.domain_id;
  const inScope = scopeDomainId
    ? items.filter(
        (item) =>
          item.source.domain_ids.includes(scopeDomainId) ||
          item.target.domain_ids.includes(scopeDomainId),
      )
    : items;
  const capped = inScope.slice(0, query.limit);
  return {
    items: capped,
    total: capped.length,
    allowed_relation_types: allowedDefs.map((def) => ({
      key: def.key,
      display_name: def.display_name,
      acyclic: def.acyclic ?? false,
    })),
    scanned_at: new Date().toISOString(),
  };
}
