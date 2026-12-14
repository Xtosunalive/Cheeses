import path from "node:path";
import {
  type PassageContextResponse,
  type PassageCursorPayload,
  PassageCursorPayloadSchema,
  type PassageMatchMode,
  type PassageRecord,
  type PassageSearchQuery,
  type PassageSearchResponse,
  normalizeTerm,
} from "@cheeses/shared";
import { type ActorFilter, canActorSeeAuthor } from "../../core/member-source-dirs.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import { buildFtsMatchExpression, segmentTextForFts } from "../../core/sqlite-fts.js";
import type { PassageFtsHitRow, PassageIndexRow } from "../../core/sqlite-passage-ops.js";

/**
 * v3.6 M35 双端共用原段取材内核（`domains/passages/retrieval.ts`，契约 06 / 07）：
 * - 本机工作台与 `v3.7` 只读 MCP 共用同一查前门禁、精确编号隔离、D4 排序与游标分页逻辑；
 * - 预留 `VectorRecallProvider` 空插槽，首期零 ONNX/向量库硬依赖；
 * - 原段正文直接从 `documentsById` 内存读模型按 `start_line..end_line` 切片，不建第二套 LRU。
 */

export interface VectorRecallProvider {
  recall(
    query: string,
    limit: number,
  ): Promise<ReadonlyArray<{ readonly passage_id: string; readonly score: number }>>;
}

const TUTORIAL_QUERY_RE = /(教程|入门|指南|上手|tutorial)/i;
const EXACT_CODE_RE = /^[A-Za-zＰ-Ｚａ-ｚ]+[0-9０-９]+[A-Za-z0-9Ｐ-Ｚａ-ｚ０-９_-]*$/u;
const EXACT_VERSION_RE = /^(?:[vV]?\d+\.\d+\.\d+|[vV]\d+\.\d+)$/;
const CJK_SEQ_RE = /[\u4e00-\u9fff]{2,}/g;

function slicePassageContent(
  markdown: string | undefined,
  startLine: number,
  endLine: number,
): string {
  if (!markdown) return "";
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const from = Math.max(0, startLine - 1);
  const to = Math.max(from + 1, endLine);
  return lines.slice(from, to).join("\n").trim();
}

function encodeCursor(payload: PassageCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeCursor(raw: string): PassageCursorPayload | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    const result = PassageCursorPayloadSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

function extractCjkBigrams(text: string): string[] {
  const bigrams = new Set<string>();
  for (const match of text.matchAll(CJK_SEQ_RE)) {
    const seq = match[0];
    for (let i = 0; i < seq.length - 1; i++) {
      bigrams.add(seq.slice(i, i + 2));
    }
  }
  return [...bigrams];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasExactTokenMatch(haystackNorm: string, exactTokenNorm: string): boolean {
  const re = new RegExp(`(?:^|[^a-z0-9_.])${escapeRegExp(exactTokenNorm)}(?=$|[^a-z0-9_.])`);
  return re.test(haystackNorm);
}

function buildRelaxedOrExpr(bigrams: readonly string[]): string {
  const clauses = bigrams
    .map((bg) => {
      const seg = segmentTextForFts(bg)
        .split(/\s+/)
        .filter((t) => t.length > 0)
        .map((t) => `"${t.replaceAll('"', '""')}"`)
        .join(" ");
      return seg ? `(${seg})` : "";
    })
    .filter((c) => c.length > 0);
  return clauses.join(" OR ");
}

function hydratePassageRecord(
  row: PassageIndexRow,
  doc: RuntimeDocument,
  content: string,
  matchMode?: PassageMatchMode,
): PassageRecord {
  const rawDir = path.posix.dirname(doc.document.relative_path);
  return {
    passage_id: row.passage_id,
    document_id: row.document_id,
    source_root: doc.document.source_root,
    relative_path: doc.document.relative_path,
    dir_path: rawDir === "." ? "" : rawDir,
    document_title: doc.document.title,
    heading_path: [...row.heading_path],
    passage_kind: row.passage_kind,
    block_id: row.block_id,
    start_line: row.start_line,
    end_line: row.end_line,
    char_count: row.char_count,
    passage_hash: row.passage_hash,
    anchors: row.anchors,
    event_date: row.event_date,
    ordinal: row.ordinal,
    content,
    match_mode: matchMode,
    pii_tagged: doc.pii_tagged,
  };
}

export class PassageRetrievalService {
  constructor(
    private readonly store: ReadModelStore,
    private readonly getLibraryId: () => string = () => "default",
    private readonly vectorProvider?: VectorRecallProvider,
  ) {}

  private isDocReadable(
    doc: RuntimeDocument | undefined,
    actor?: ActorFilter,
  ): doc is RuntimeDocument {
    if (!doc) return false;
    if (doc.document.mount_status !== "mounted" || doc.document.excluded_by_blacklist) {
      return false;
    }
    return canActorSeeAuthor(actor, doc.document.author_user_id);
  }

  private getIndexEpoch(): string {
    const meta = this.store.getMeta();
    return `${meta.currentOntologyVersion}:${meta.lastSyncedAt ?? ""}`;
  }

  async search(query: PassageSearchQuery, actor?: ActorFilter): Promise<PassageSearchResponse> {
    const libraryId = this.getLibraryId();
    const indexEpoch = this.getIndexEpoch();

    let offset = 0;
    if (query.cursor) {
      const parsed = decodeCursor(query.cursor);
      if (!parsed || parsed.library_id !== libraryId || parsed.index_epoch !== indexEpoch) {
        return {
          items: [],
          next_cursor: null,
          total: 0,
          cursor_invalidated: true,
        };
      }
      offset = parsed.offset;
    }

    const passagesEngine = this.store.passages;
    if (!passagesEngine) {
      return { items: [], next_cursor: null, total: 0 };
    }

    const rawTerms = query.q
      .trim()
      .split(/\s+/)
      .map((t) => normalizeTerm(t))
      .filter((t) => t.length > 0);
    const exactTokens = rawTerms.filter((t) => EXACT_CODE_RE.test(t) || EXACT_VERSION_RE.test(t));

    // 精确编号/版本不带 * 通配，避免 P180 / 1.12.50 与 P18 / 1.12.5 误混
    const strictExpr =
      exactTokens.length > 0
        ? rawTerms
            .map((t) => `"${segmentTextForFts(t).replaceAll('"', '""')}"`)
            .filter((t) => t !== '""')
            .join(" ")
        : buildFtsMatchExpression(query.q);

    const candidateMap = new Map<string, { row: PassageFtsHitRow; scoreBoost: number }>();
    if (strictExpr) {
      for (const row of passagesEngine.queryFts(strictExpr, 200)) {
        candidateMap.set(row.passage_id, { row, scoreBoost: 1.0 });
      }
    }

    // 中文双字覆盖率放宽部分匹配（严格匹配不足且不含精确编号锁定）
    const bigrams = extractCjkBigrams(normalizeTerm(query.q));
    if (
      candidateMap.size < query.limit + offset &&
      bigrams.length >= 2 &&
      exactTokens.length === 0
    ) {
      const relaxedExpr = buildRelaxedOrExpr(bigrams);
      if (relaxedExpr) {
        for (const row of passagesEngine.queryFts(relaxedExpr, 200)) {
          if (!candidateMap.has(row.passage_id)) {
            candidateMap.set(row.passage_id, { row, scoreBoost: 0.4 });
          }
        }
      }
    }

    if (this.vectorProvider) {
      const vecHits = await this.vectorProvider.recall(query.q, 50);
      for (const hit of vecHits) {
        if (!candidateMap.has(hit.passage_id)) {
          const row = passagesEngine.getById(hit.passage_id);
          if (row) {
            candidateMap.set(row.passage_id, {
              row: { ...row, bm25_rank: -hit.score },
              scoreBoost: 0.5,
            });
          }
        }
      }
    }

    const isTutorialQuery = query.tutorial_mode || TUTORIAL_QUERY_RE.test(query.q);
    const scored: Array<{
      record: PassageRecord;
      d4Tier: number;
      hasDate: number;
      eventDate: string;
      coverage: number;
      bm25: number;
    }> = [];

    for (const { row, scoreBoost } of candidateMap.values()) {
      const doc = this.store.documentsById.get(row.document_id);
      if (!this.isDocReadable(doc, actor)) continue;
      if (query.project_scope && row.anchors.project_scope !== normalizeTerm(query.project_scope)) {
        continue;
      }
      if (query.dir_prefix && !doc.document.relative_path.startsWith(query.dir_prefix)) {
        continue;
      }
      if (query.passage_kind && row.passage_kind !== query.passage_kind) {
        continue;
      }

      const content = slicePassageContent(doc.content_markdown, row.start_line, row.end_line);
      const haystackNorm = normalizeTerm(
        `${row.heading_path.join(" ")} ${content} ${row.anchors.codes.join(" ")} ${row.anchors.versions.join(" ")} ${row.anchors.tags.join(" ")} ${row.anchors.wikilinks.join(" ")}`,
      );

      // 精确编号/版本硬隔离校验
      if (exactTokens.length > 0) {
        const allExactMatched = exactTokens.every(
          (tok) =>
            row.anchors.codes.includes(tok) ||
            row.anchors.versions.includes(tok) ||
            hasExactTokenMatch(haystackNorm, tok),
        );
        if (!allExactMatched) continue;
      }

      // 中文双字覆盖率过滤（对宽松召回过滤低于 50% 覆盖的噪声）
      let coverage = 1.0;
      if (bigrams.length > 0) {
        const matched = bigrams.filter((bg) => haystackNorm.includes(bg)).length;
        coverage = matched / bigrams.length;
        if (scoreBoost < 1.0 && coverage < 0.5) continue;
      }

      const allTermsPresent = rawTerms.every((t) => haystackNorm.includes(t));
      const matchMode: PassageMatchMode = allTermsPresent ? "same_passage" : "scattered";

      // D4 排序：tutorial_mode 优先 blockquote/教程；否则实践/callout 优先于 blockquote
      const isTutorialBlock =
        row.passage_kind === "blockquote" || row.anchors.tags.includes("教程");
      const d4Tier = isTutorialQuery
        ? isTutorialBlock
          ? 2
          : 1
        : row.passage_kind === "blockquote"
          ? 1
          : 2;

      scored.push({
        record: hydratePassageRecord(row, doc, content, matchMode),
        d4Tier,
        hasDate: row.event_date ? 1 : 0,
        eventDate: row.event_date ?? "",
        coverage,
        bm25: row.bm25_rank,
      });
    }

    scored.sort((a, b) => {
      if (b.d4Tier !== a.d4Tier) return b.d4Tier - a.d4Tier;
      const modeA = a.record.match_mode === "same_passage" ? 1 : 0;
      const modeB = b.record.match_mode === "same_passage" ? 1 : 0;
      if (modeB !== modeA) return modeB - modeA;
      if (b.hasDate !== a.hasDate) return b.hasDate - a.hasDate;
      if (a.hasDate === 1 && b.hasDate === 1 && b.eventDate !== a.eventDate) {
        return b.eventDate.localeCompare(a.eventDate);
      }
      if (a.hasDate === 0 && b.hasDate === 0) {
        const pathCmp = a.record.relative_path.localeCompare(b.record.relative_path);
        if (pathCmp !== 0) return pathCmp;
        return a.record.start_line - b.record.start_line;
      }
      if (b.coverage !== a.coverage) return b.coverage - a.coverage;
      return a.bm25 - b.bm25;
    });

    const total = scored.length;
    const pageItems = scored.slice(offset, offset + query.limit).map((item) => item.record);
    const nextOffset = offset + pageItems.length;
    const nextCursor =
      nextOffset < total
        ? encodeCursor({
            library_id: libraryId,
            index_epoch: indexEpoch,
            offset: nextOffset,
          })
        : null;

    return {
      items: pageItems,
      next_cursor: nextCursor,
      total,
    };
  }

  getContext(
    passageId: string,
    before: number,
    after: number,
    actor?: ActorFilter,
  ): PassageContextResponse | null {
    const passagesEngine = this.store.passages;
    if (!passagesEngine) return null;
    const targetRow = passagesEngine.getById(passageId);
    if (!targetRow) return null;

    const doc = this.store.documentsById.get(targetRow.document_id);
    if (!this.isDocReadable(doc, actor)) return null;

    const adj = passagesEngine.listAdjacent(
      targetRow.document_id,
      targetRow.ordinal,
      before,
      after,
    );
    return {
      target: hydratePassageRecord(
        targetRow,
        doc,
        slicePassageContent(doc.content_markdown, targetRow.start_line, targetRow.end_line),
      ),
      before: adj.before.map((r) =>
        hydratePassageRecord(
          r,
          doc,
          slicePassageContent(doc.content_markdown, r.start_line, r.end_line),
        ),
      ),
      after: adj.after.map((r) =>
        hydratePassageRecord(
          r,
          doc,
          slicePassageContent(doc.content_markdown, r.start_line, r.end_line),
        ),
      ),
    };
  }
}
