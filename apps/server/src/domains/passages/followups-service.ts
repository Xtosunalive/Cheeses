import type {
  MountedPassageLink,
  PassageAnchor,
  PassageAnchors,
  PassageFollowupAnchorMatch,
  PassageFollowupCandidate,
  PassageFollowupsResponse,
  PassageLink,
  PassageRecord,
} from "@cheeses/shared";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { PassageLinksStore } from "../../core/passage-links-store.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { segmentTextForFts } from "../../core/sqlite-fts.js";
import type { PassageIndexRow } from "../../core/sqlite-passage-ops.js";
import { anchorMatchesPassage } from "./links-service.js";
import { hydratePassageRecord, slicePassageContent } from "./ranking.js";
import { isDocReadable } from "./read-gate.js";

/**
 * 锚点聚合后续原段服务（v3.6 M37 / R22 / AC-R21-02）：
 * - 按确定性锚点（`tags / codes / versions / wikilinks`）跨篇聚合后续/相关原段；
 * - 仅两端均有显式 `frontmatter.project` 且不同时硬隔离；
 * - 严格按两端可读范围取交集（`isDocReadable`），有显式日期降序，无日期置后按路径+行号稳排。
 */

const MAX_FTS_HITS_PER_ANCHOR = 50;
const MAX_FOLLOWUP_CANDIDATES = 50;

type AnchorEntry = PassageFollowupAnchorMatch;

function collectAnchors(anchors: PassageAnchors): AnchorEntry[] {
  const out: AnchorEntry[] = [];
  for (const value of anchors.codes) out.push({ kind: "code", value });
  for (const value of anchors.versions) out.push({ kind: "version", value });
  for (const value of anchors.tags) out.push({ kind: "tag", value });
  for (const value of anchors.wikilinks) out.push({ kind: "wikilink", value });
  return out;
}

function matchAnchorIntersection(
  baseAnchors: PassageAnchors,
  candAnchors: PassageAnchors,
): AnchorEntry[] {
  const matched: AnchorEntry[] = [];
  const check = (kind: AnchorEntry["kind"], a: readonly string[], b: readonly string[]) => {
    if (a.length === 0 || b.length === 0) return;
    const setB = new Set(b);
    for (const v of a) {
      if (setB.has(v)) matched.push({ kind, value: v });
    }
  };
  check("code", baseAnchors.codes, candAnchors.codes);
  check("version", baseAnchors.versions, candAnchors.versions);
  check("tag", baseAnchors.tags, candAnchors.tags);
  check("wikilink", baseAnchors.wikilinks, candAnchors.wikilinks);
  return matched;
}

function buildAnchorFtsExpr(value: string): string {
  const tokens = segmentTextForFts(value)
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .map((t) => `"${t.replaceAll('"', '""')}"`);
  if (tokens.length === 0) return "";
  return `anchors_text : (${tokens.join(" ")})`;
}

function rowMatchesAnchor(row: PassageIndexRow, anchor: PassageAnchor): boolean {
  if (anchor.document_id !== row.document_id) return false;
  if (anchor.block_id && row.block_id && anchor.block_id === row.block_id) return true;
  return !(anchor.last_end_line < row.start_line || anchor.last_start_line > row.end_line);
}

function findDirectLink(
  baseRow: PassageIndexRow,
  candPassage: PassageRecord,
  allLinks: readonly PassageLink[],
): MountedPassageLink | null {
  for (const link of allLinks) {
    if (link.status !== "active") continue;
    const baseIsSource =
      rowMatchesAnchor(baseRow, link.source) && anchorMatchesPassage(link.target, candPassage);
    const baseIsTarget =
      rowMatchesAnchor(baseRow, link.target) && anchorMatchesPassage(link.source, candPassage);
    if (!baseIsSource && !baseIsTarget) continue;
    const peerAnchor = baseIsSource ? link.target : link.source;
    return {
      link_id: link.id,
      relation_type: link.relation_type,
      origin: link.origin,
      status: link.status,
      direction: baseIsSource ? "outgoing" : "incoming",
      peer_document_id: peerAnchor.document_id,
      peer_relative_path: candPassage.relative_path,
      peer_title: candPassage.document_title,
      peer_block_id: peerAnchor.block_id ?? null,
      peer_start_line: peerAnchor.last_start_line,
      peer_end_line: peerAnchor.last_end_line,
      peer_exact: peerAnchor.selector.exact,
      peer_event_date: candPassage.event_date,
      created_by: link.created_by,
      created_at: link.created_at,
      updated_at: link.updated_at,
    };
  }
  return null;
}

export class PassageFollowupsService {
  constructor(
    private readonly store: ReadModelStore,
    private readonly linksStore: PassageLinksStore,
  ) {}

  private queryCandidateRowsByAnchors(
    base: {
      passage_id: string;
      document_id: string;
      anchors: PassageAnchors;
    },
    actor?: ActorFilter,
  ): Array<{ row: PassageIndexRow; matchedAnchors: AnchorEntry[] }> {
    const passagesEngine = this.store.passages;
    if (!passagesEngine) return [];
    const baseAnchors = collectAnchors(base.anchors);
    if (baseAnchors.length === 0) return [];

    const candidateMap = new Map<string, PassageIndexRow>();
    for (const anchor of baseAnchors) {
      const expr = buildAnchorFtsExpr(anchor.value);
      if (!expr) continue;
      for (const hit of passagesEngine.queryFts(expr, MAX_FTS_HITS_PER_ANCHOR)) {
        if (!candidateMap.has(hit.passage_id)) {
          candidateMap.set(hit.passage_id, hit);
        }
      }
    }

    const out: Array<{ row: PassageIndexRow; matchedAnchors: AnchorEntry[] }> = [];
    for (const row of candidateMap.values()) {
      if (row.passage_id === base.passage_id) continue;
      if (row.document_id === base.document_id) continue;
      const doc = this.store.documentsById.get(row.document_id);
      if (!isDocReadable(doc, actor)) continue;
      if (
        base.anchors.project_scope &&
        row.anchors.project_scope &&
        base.anchors.project_scope !== row.anchors.project_scope
      ) {
        continue;
      }
      const matchedAnchors = matchAnchorIntersection(base.anchors, row.anchors);
      if (matchedAnchors.length === 0) continue;
      out.push({ row, matchedAnchors });
    }
    return out;
  }

  getFollowups(passageId: string, actor?: ActorFilter): PassageFollowupsResponse | null {
    const passagesEngine = this.store.passages;
    if (!passagesEngine) return null;
    const baseRow = passagesEngine.getById(passageId);
    if (!baseRow) return null;
    const baseDoc = this.store.documentsById.get(baseRow.document_id);
    if (!isDocReadable(baseDoc, actor)) return null;

    const matched = this.queryCandidateRowsByAnchors(baseRow, actor);
    const allLinks = this.linksStore.readAllLinksSafe().links;

    const candidates: Array<{
      record: PassageRecord;
      matchedAnchors: AnchorEntry[];
      linked: MountedPassageLink | null;
    }> = [];

    for (const { row, matchedAnchors } of matched) {
      const doc = this.store.documentsById.get(row.document_id);
      if (!doc) continue;
      const content = slicePassageContent(doc.content_markdown, row.start_line, row.end_line);
      const record = hydratePassageRecord(row, doc, content);
      candidates.push({
        record,
        matchedAnchors,
        linked: findDirectLink(baseRow, record, allLinks),
      });
    }

    candidates.sort((a, b) => {
      const dateA = a.record.event_date;
      const dateB = b.record.event_date;
      if (dateA && dateB && dateA !== dateB) return dateB.localeCompare(dateA);
      if (dateA && !dateB) return -1;
      if (!dateA && dateB) return 1;
      const pathCmp = a.record.relative_path.localeCompare(b.record.relative_path);
      if (pathCmp !== 0) return pathCmp;
      return a.record.start_line - b.record.start_line;
    });

    const sliced = candidates.slice(0, MAX_FOLLOWUP_CANDIDATES);
    const items: PassageFollowupCandidate[] = sliced.map((c) => ({
      passage: c.record,
      matched_anchors: c.matchedAnchors,
      linked: c.linked,
    }));

    return {
      passage_id: passageId,
      items,
      total: candidates.length,
    };
  }

  attachFollowupCounts(passages: readonly PassageRecord[], actor?: ActorFilter): PassageRecord[] {
    if (passages.length === 0) return [];
    const passagesEngine = this.store.passages;
    if (!passagesEngine) return [...passages];

    const ftsCache = new Map<string, PassageIndexRow[]>();
    const queryAnchor = (value: string): PassageIndexRow[] => {
      let cached = ftsCache.get(value);
      if (!cached) {
        const expr = buildAnchorFtsExpr(value);
        cached = expr ? passagesEngine.queryFts(expr, MAX_FTS_HITS_PER_ANCHOR) : [];
        ftsCache.set(value, cached);
      }
      return cached;
    };

    return passages.map((passage) => {
      const anchors = collectAnchors(passage.anchors);
      if (anchors.length === 0) {
        return { ...passage, followup_count: 0 };
      }
      const seenIds = new Set<string>();
      for (const anchor of anchors) {
        for (const row of queryAnchor(anchor.value)) {
          if (seenIds.has(row.passage_id)) continue;
          if (row.passage_id === passage.passage_id) continue;
          if (row.document_id === passage.document_id) continue;
          const doc = this.store.documentsById.get(row.document_id);
          if (!isDocReadable(doc, actor)) continue;
          if (
            passage.anchors.project_scope &&
            row.anchors.project_scope &&
            passage.anchors.project_scope !== row.anchors.project_scope
          ) {
            continue;
          }
          if (matchAnchorIntersection(passage.anchors, row.anchors).length === 0) continue;
          seenIds.add(row.passage_id);
        }
      }
      return { ...passage, followup_count: seenIds.size };
    });
  }
}
