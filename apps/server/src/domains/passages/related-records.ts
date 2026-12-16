import type {
  PassageAnchors,
  PassageFollowupAnchorMatch,
  PassageFollowupCandidate,
  PassageFollowupsResponse,
  PassageRecord,
} from "@cheeses/shared";
import { isDocumentVisibleToActor } from "../../core/document-visibility.js";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { segmentTextForFts } from "../../core/sqlite-fts.js";
import type { PassageIndexRow } from "../../core/sqlite-passage-ops.js";
import { hydratePassageRecord, slicePassageContent } from "./ranking.js";

/**
 * 原段共同线索相关记录服务（M36 / D22：取代原 `followups-service.ts` 的手工关系依赖）：
 * - 按可核验的共同线索（`tags / codes / versions / 可读共同双链目标`）聚合跨篇相关记录；
 * - 相同词面但指向不同文档（或任一端指向不可读目标）的双链不作共同引用依据；
 * - 仅两端均有显式 `frontmatter.project` 且不同时硬隔离；严格按两端可读范围取交集。
 */

const MAX_FTS_HITS_PER_ANCHOR = 50;
const MAX_RELATED_CANDIDATES = 50;

export type PassageLinkTargetLookup = (
  sourceDocId: string,
  startLine: number,
  endLine: number,
  actor?: ActorFilter,
) => ReadonlyMap<string, string>;

function collectAnchors(anchors: PassageAnchors): PassageFollowupAnchorMatch[] {
  const out: PassageFollowupAnchorMatch[] = [];
  for (const value of anchors.codes) out.push({ kind: "code", value });
  for (const value of anchors.versions) out.push({ kind: "version", value });
  for (const value of anchors.tags) out.push({ kind: "tag", value });
  for (const value of anchors.wikilinks) out.push({ kind: "wikilink", value });
  return out;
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

function matchCommonClues(
  baseAnchors: PassageAnchors,
  candAnchors: PassageAnchors,
  baseReadableTargets?: ReadonlyMap<string, string>,
  candReadableTargets?: ReadonlyMap<string, string>,
): PassageFollowupAnchorMatch[] {
  const matched: PassageFollowupAnchorMatch[] = [];
  const check = (kind: "code" | "version" | "tag", a: readonly string[], b: readonly string[]) => {
    if (a.length === 0 || b.length === 0) return;
    const setB = new Set(b);
    for (const v of a) {
      if (setB.has(v)) matched.push({ kind, value: v });
    }
  };
  check("code", baseAnchors.codes, candAnchors.codes);
  check("version", baseAnchors.versions, candAnchors.versions);
  check("tag", baseAnchors.tags, candAnchors.tags);

  if (baseReadableTargets !== undefined && candReadableTargets !== undefined) {
    for (const [targetDocId, label] of baseReadableTargets) {
      if (candReadableTargets.has(targetDocId)) {
        matched.push({ kind: "wikilink", value: label });
      }
    }
  } else if (baseAnchors.wikilinks.length > 0 && candAnchors.wikilinks.length > 0) {
    const setB = new Set(candAnchors.wikilinks);
    for (const v of baseAnchors.wikilinks) {
      if (setB.has(v)) matched.push({ kind: "wikilink", value: v });
    }
  }
  return matched;
}

export class PassageRelatedRecordsService {
  constructor(
    private readonly store: ReadModelStore,
    private readonly resolveReadableTargets?: PassageLinkTargetLookup,
  ) {}

  private queryCandidateRowsByAnchors(
    base: {
      passage_id: string;
      document_id: string;
      anchors: PassageAnchors;
    },
    actor?: ActorFilter,
  ): PassageIndexRow[] {
    const passagesEngine = this.store.passages;
    if (!passagesEngine) return [];
    const anchorEntries = collectAnchors(base.anchors);
    if (anchorEntries.length === 0) return [];

    const ignorePaths = this.store.getOntology().ignore_paths;
    const seen = new Map<string, PassageIndexRow>();
    for (const entry of anchorEntries) {
      const expr = buildAnchorFtsExpr(entry.value);
      if (!expr) continue;
      for (const row of passagesEngine.queryFts(expr, MAX_FTS_HITS_PER_ANCHOR)) {
        if (row.passage_id === base.passage_id || row.document_id === base.document_id) continue;
        if (seen.has(row.passage_id)) continue;
        if (
          base.anchors.project_scope &&
          row.anchors.project_scope &&
          base.anchors.project_scope !== row.anchors.project_scope
        ) {
          continue;
        }
        const doc = this.store.documentsById.get(row.document_id);
        if (!isDocumentVisibleToActor(doc, actor, ignorePaths)) continue;
        seen.set(row.passage_id, row);
      }
    }
    return [...seen.values()];
  }

  getRelatedRecords(passageId: string, actor?: ActorFilter): PassageFollowupsResponse | null {
    const passagesEngine = this.store.passages;
    if (!passagesEngine) return null;
    const baseRow = passagesEngine.getById(passageId);
    if (!baseRow) return null;
    const ignorePaths = this.store.getOntology().ignore_paths;
    const baseDoc = this.store.documentsById.get(baseRow.document_id);
    if (!isDocumentVisibleToActor(baseDoc, actor, ignorePaths)) return null;

    const baseTargets = this.resolveReadableTargets?.(
      baseRow.document_id,
      baseRow.start_line,
      baseRow.end_line,
      actor,
    );
    const candidateRows = this.queryCandidateRowsByAnchors(baseRow, actor);
    const candidates: PassageFollowupCandidate[] = [];

    for (const row of candidateRows) {
      const doc = this.store.documentsById.get(row.document_id);
      if (!isDocumentVisibleToActor(doc, actor, ignorePaths)) continue;
      const candTargets = this.resolveReadableTargets?.(
        row.document_id,
        row.start_line,
        row.end_line,
        actor,
      );
      const matched = matchCommonClues(baseRow.anchors, row.anchors, baseTargets, candTargets);
      if (matched.length === 0) continue;

      const passage = hydratePassageRecord(
        row,
        doc,
        slicePassageContent(doc.content_markdown, row.start_line, row.end_line),
      );
      candidates.push({ passage, matched_anchors: matched });
    }

    candidates.sort((a, b) => {
      const dateA = a.passage.event_date;
      const dateB = b.passage.event_date;
      if (dateA && dateB && dateA !== dateB) return dateB.localeCompare(dateA);
      if (dateA && !dateB) return -1;
      if (!dateA && dateB) return 1;
      return (
        a.passage.relative_path.localeCompare(b.passage.relative_path) ||
        a.passage.start_line - b.passage.start_line
      );
    });

    const sliced = candidates.slice(0, MAX_RELATED_CANDIDATES);
    return { passage_id: passageId, items: sliced, total: candidates.length };
  }

  attachRelatedCounts(items: PassageRecord[], actor?: ActorFilter): PassageRecord[] {
    if (items.length === 0) return items;
    return items.map((item) => {
      const baseTargets = this.resolveReadableTargets?.(
        item.document_id,
        item.start_line,
        item.end_line,
        actor,
      );
      const rows = this.queryCandidateRowsByAnchors(item, actor);
      let count = 0;
      for (const row of rows) {
        const candTargets = this.resolveReadableTargets?.(
          row.document_id,
          row.start_line,
          row.end_line,
          actor,
        );
        if (matchCommonClues(item.anchors, row.anchors, baseTargets, candTargets).length > 0) {
          count += 1;
        }
      }
      return { ...item, followup_count: count };
    });
  }
}
