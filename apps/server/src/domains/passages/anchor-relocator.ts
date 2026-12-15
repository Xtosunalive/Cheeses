import type { PassageAnchor, PassageLink } from "@cheeses/shared";
import { diffLevenshtein, diffMain, matchMain } from "diff-match-patch-es";
import type { PassageLinksStore } from "../../core/passage-links-store.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import { isDocReadable } from "./read-gate.js";

/**
 * W3C 锚点同篇三阶重定位与整篇删除处理（v3.6 M36 / VAL-19）：
 * - 若 `document_id` 不在当前活跃可读 `documents` 中，一律翻为 `needs_review` 并记审计；
 * - 若同 `document_id` 仍在，依次按：① `^block-id` → ② 精确 `TextQuoteSelector` →
 *   ③ `diff-match-patch-es`（取 `exact` 头/尾 32 字在 `last_start_line ± 40` 行窗口唯一匹配，
 *   `matchDistance = 窗口字符长 × 2` + 中间差异校验 ≤ 0.3）；多候选或失配标 `needs_review`，严禁跨篇改绑。
 */

export interface RelocationResult {
  readonly checked: number;
  readonly updated: number;
  readonly flaggedNeedsReview: number;
}

const HEAD_TAIL_LEN = 32;
const WINDOW_LINE_RADIUS = 40;
const MAX_DIFF_RATIO = 0.3;

function splitLines(markdown: string): string[] {
  return markdown.replace(/\r\n/g, "\n").split("\n");
}

function lineRangeFromOffsets(
  text: string,
  startOffset: number,
  endOffset: number,
): { startLine: number; endLine: number } {
  const beforeStart = text.slice(0, startOffset);
  const beforeEnd = text.slice(0, Math.max(startOffset, endOffset - 1));
  const startLine = beforeStart.split("\n").length;
  const endLine = Math.max(startLine, beforeEnd.split("\n").length);
  return { startLine, endLine };
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  while (true) {
    const found = haystack.indexOf(needle, idx);
    if (found === -1) break;
    count += 1;
    if (count > 1) return count;
    idx = found + 1;
  }
  return count;
}

function findAllOccurrences(haystack: string, needle: string): number[] {
  if (!needle) return [];
  const positions: number[] = [];
  let idx = 0;
  while (true) {
    const found = haystack.indexOf(needle, idx);
    if (found === -1) break;
    positions.push(found);
    idx = found + 1;
  }
  return positions;
}

function buildSelectorFromRange(
  markdown: string,
  startOffset: number,
  endOffset: number,
): PassageAnchor["selector"] {
  const exact = markdown.slice(startOffset, endOffset).trim().slice(0, 200);
  const prefix = markdown.slice(Math.max(0, startOffset - 32), startOffset);
  const suffix = markdown.slice(endOffset, endOffset + 32);
  return { exact: exact || " ", prefix, suffix };
}

function tryBlockIdRelocate(
  anchor: PassageAnchor,
  doc: RuntimeDocument,
  markdown: string,
): PassageAnchor | null {
  if (!anchor.block_id) return null;
  const lines = splitLines(markdown);
  const token = `^${anchor.block_id}`;
  const matchedLines: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (
      new RegExp(
        `(?:^|\\s)\\^${anchor.block_id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s|$)`,
      ).test(line)
    ) {
      matchedLines.push(i + 1);
    }
  }
  if (matchedLines.length !== 1) return null;
  const endLine = matchedLines[0]!;
  let startLine = endLine;
  while (startLine > 1 && (lines[startLine - 2] ?? "").trim().length > 0) {
    startLine -= 1;
  }
  const blockText = lines
    .slice(startLine - 1, endLine)
    .join("\n")
    .replace(token, "")
    .trim();
  const exact = (blockText || anchor.selector.exact).slice(0, 200);
  return {
    ...anchor,
    relative_path: doc.document.relative_path,
    last_start_line: startLine,
    last_end_line: endLine,
    selector: {
      exact,
      prefix: anchor.selector.prefix,
      suffix: anchor.selector.suffix,
    },
  };
}

function tryExactQuoteRelocate(
  anchor: PassageAnchor,
  doc: RuntimeDocument,
  markdown: string,
): { matched: true; anchor: PassageAnchor } | { matched: false; ambiguous: boolean } {
  const exact = anchor.selector.exact.replace(/\r\n/g, "\n");
  const positions = findAllOccurrences(markdown, exact);
  if (positions.length === 0) {
    return { matched: false, ambiguous: false };
  }

  let chosenOffset: number | null = null;
  if (positions.length === 1) {
    chosenOffset = positions[0]!;
  } else {
    const narrowed = positions.filter((pos) => {
      const before = markdown.slice(Math.max(0, pos - anchor.selector.prefix.length), pos);
      const after = markdown.slice(
        pos + exact.length,
        pos + exact.length + anchor.selector.suffix.length,
      );
      const prefixOk = !anchor.selector.prefix || before === anchor.selector.prefix;
      const suffixOk = !anchor.selector.suffix || after === anchor.selector.suffix;
      return prefixOk && suffixOk;
    });
    if (narrowed.length !== 1) {
      return { matched: false, ambiguous: true };
    }
    chosenOffset = narrowed[0]!;
  }

  const { startLine, endLine } = lineRangeFromOffsets(
    markdown,
    chosenOffset,
    chosenOffset + exact.length,
  );
  return {
    matched: true,
    anchor: {
      ...anchor,
      relative_path: doc.document.relative_path,
      last_start_line: startLine,
      last_end_line: endLine,
      selector: buildSelectorFromRange(markdown, chosenOffset, chosenOffset + exact.length),
    },
  };
}

function tryDmpWindowRelocate(
  anchor: PassageAnchor,
  doc: RuntimeDocument,
  markdown: string,
): PassageAnchor | null {
  const exact = anchor.selector.exact.replace(/\r\n/g, "\n");
  if (!exact) return null;

  const lines = splitLines(markdown);
  const winStartLine = Math.max(1, anchor.last_start_line - WINDOW_LINE_RADIUS);
  const winEndLine = Math.min(lines.length, anchor.last_end_line + WINDOW_LINE_RADIUS);
  const windowText = lines.slice(winStartLine - 1, winEndLine).join("\n");
  if (!windowText) return null;

  const head = exact.slice(0, Math.min(HEAD_TAIL_LEN, exact.length));
  const tail = exact.slice(Math.max(0, exact.length - HEAD_TAIL_LEN));

  if (countOccurrences(windowText, head) > 1 || countOccurrences(windowText, tail) > 1) {
    return null;
  }

  const approxOffsetInWin = lines
    .slice(winStartLine - 1, Math.max(winStartLine - 1, anchor.last_start_line - 1))
    .join("\n").length;

  const dmpOpts = {
    matchThreshold: MAX_DIFF_RATIO,
    matchDistance: Math.max(1, windowText.length * 2),
  };

  const headIdx = matchMain(windowText, head, approxOffsetInWin, dmpOpts);
  if (headIdx === -1) return null;

  const expectedTailOffset = Math.min(
    windowText.length,
    headIdx + Math.max(0, exact.length - tail.length),
  );
  const tailIdx =
    head === tail && exact.length <= HEAD_TAIL_LEN
      ? headIdx
      : matchMain(windowText, tail, expectedTailOffset, dmpOpts);
  if (tailIdx === -1 || tailIdx < headIdx) return null;

  const candidateEnd = tailIdx + tail.length;
  const candidateText = windowText.slice(headIdx, candidateEnd);
  const dist = diffLevenshtein(diffMain(exact, candidateText));
  const ratio = dist / Math.max(exact.length, candidateText.length, 1);
  if (ratio > MAX_DIFF_RATIO) {
    return null;
  }

  const globalStartOffset =
    (winStartLine > 1 ? lines.slice(0, winStartLine - 1).join("\n").length + 1 : 0) + headIdx;
  const globalEndOffset = globalStartOffset + candidateText.length;
  const { startLine, endLine } = lineRangeFromOffsets(markdown, globalStartOffset, globalEndOffset);

  return {
    ...anchor,
    relative_path: doc.document.relative_path,
    last_start_line: startLine,
    last_end_line: endLine,
    selector: buildSelectorFromRange(markdown, globalStartOffset, globalEndOffset),
  };
}

function relocateAnchorInDocument(
  anchor: PassageAnchor,
  doc: RuntimeDocument,
): PassageAnchor | null {
  const rawMarkdown = doc.content_markdown;
  if (!rawMarkdown) return null;
  const markdown = rawMarkdown.replace(/\r\n/g, "\n");

  const byBlock = tryBlockIdRelocate(anchor, doc, markdown);
  if (byBlock) return byBlock;

  const byExact = tryExactQuoteRelocate(anchor, doc, markdown);
  if (byExact.matched) return byExact.anchor;
  if (byExact.ambiguous) return null;

  return tryDmpWindowRelocate(anchor, doc, markdown);
}

function anchorsEqual(a: PassageAnchor, b: PassageAnchor): boolean {
  return (
    a.document_id === b.document_id &&
    a.relative_path === b.relative_path &&
    (a.block_id ?? null) === (b.block_id ?? null) &&
    a.last_start_line === b.last_start_line &&
    a.last_end_line === b.last_end_line &&
    a.selector.exact === b.selector.exact &&
    a.selector.prefix === b.selector.prefix &&
    a.selector.suffix === b.selector.suffix
  );
}

export class PassageAnchorRelocator {
  constructor(
    private readonly store: ReadModelStore,
    private readonly linksStore: PassageLinksStore,
  ) {}

  async relocateAffectedLinks(changedDocumentIds?: ReadonlySet<string>): Promise<RelocationResult> {
    const { links: existing, corruptError } = this.linksStore.readAllLinksSafe();
    if (corruptError || existing.length === 0) {
      return { checked: 0, updated: 0, flaggedNeedsReview: 0 };
    }

    const result = await this.linksStore.enqueueWrite((currentLinks) => {
      let checked = 0;
      let updated = 0;
      let flaggedNeedsReview = 0;
      const now = new Date().toISOString();
      let anyChanged = false;

      const nextLinks: PassageLink[] = currentLinks.map((link) => {
        if (link.status !== "active") {
          return link;
        }
        checked += 1;

        let nextSource = link.source;
        let nextTarget = link.target;
        let nextStatus: PassageLink["status"] = link.status;
        let linkModified = false;

        for (const side of ["source", "target"] as const) {
          const anchor = side === "source" ? nextSource : nextTarget;
          const doc = this.store.documentsById.get(anchor.document_id);
          if (!isDocReadable(doc)) {
            nextStatus = "needs_review";
            linkModified = true;
            continue;
          }
          if (changedDocumentIds && !changedDocumentIds.has(anchor.document_id)) {
            continue;
          }
          const relocated = relocateAnchorInDocument(anchor, doc);
          if (!relocated) {
            nextStatus = "needs_review";
            linkModified = true;
          } else if (!anchorsEqual(anchor, relocated)) {
            if (side === "source") nextSource = relocated;
            else nextTarget = relocated;
            linkModified = true;
          }
        }

        if (!linkModified) {
          return link;
        }

        anyChanged = true;
        updated += 1;
        if (nextStatus === "needs_review") {
          flaggedNeedsReview += 1;
        }
        return {
          ...link,
          status: nextStatus,
          source: nextSource,
          target: nextTarget,
          updated_at: now,
        };
      });

      if (!anyChanged) {
        return {
          nextLinks: [...currentLinks],
          audit: null,
          result: { checked, updated: 0, flaggedNeedsReview: 0 },
        };
      }

      return {
        nextLinks,
        audit: {
          actorUserId: "system:relocator",
          actorRole: "system",
          actionId: "passage_link.relocate",
          targetRef: "passage-links",
          detailSummary: `checked=${checked}, updated=${updated}, needs_review=${flaggedNeedsReview}`,
        },
        result: { checked, updated, flaggedNeedsReview },
      };
    });

    return result ?? { checked: 0, updated: 0, flaggedNeedsReview: 0 };
  }
}
