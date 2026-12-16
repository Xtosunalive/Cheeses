import { type DocumentAmbiguousWikilink, normalizeTerm } from "@cheeses/shared";
import type { MouseEvent as ReactMouseEvent } from "react";
import type { ExistingConceptOption, SelectionAnchor } from "./SelectionToolbar";
import {
  type TextSelectionCreatePayload,
  findEnclosingElement,
  normalizeSelectedTerm,
} from "./wikilink-utils";

export function buildAmbiguousWikilinkAnchor(
  item: DocumentAmbiguousWikilink,
  element: HTMLElement,
  container: HTMLDivElement | null,
  rawLines: readonly string[],
): SelectionAnchor | null {
  if (!container) return null;
  const domRect = element.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  const excerpt = (rawLines[item.line - 1] ?? item.target).trim();
  return {
    text: item.target,
    lineNo: item.line,
    excerpt,
    rect: {
      left: domRect.left,
      top: domRect.top,
      right: domRect.right,
      bottom: domRect.bottom,
      width: domRect.width,
      height: domRect.height,
    },
    containerLeft: containerRect.left,
    containerRight: containerRect.right,
  };
}

/**
 * 文档阅读区划词选区解析纯辅助（从 `WikilinkMarkdownPreview.tsx` 拆出，确保主组件函数 ≤ 200 行）。
 */
export function resolvePreviewMouseUpSelection(params: {
  event: ReactMouseEvent<HTMLDivElement>;
  container: HTMLDivElement | null;
  rawLines: readonly string[];
  quickStashMode: boolean;
  existingConcepts: readonly ExistingConceptOption[];
  onCreateFromSelection?: (payload: TextSelectionCreatePayload) => void;
  onStashFromSelection?: (payload: TextSelectionCreatePayload) => void;
  onCloseHoverCard: () => void;
}): SelectionAnchor | null | undefined {
  const {
    event,
    container,
    rawLines,
    quickStashMode,
    existingConcepts,
    onCreateFromSelection,
    onStashFromSelection,
    onCloseHoverCard,
  } = params;
  if (!onCreateFromSelection || !container) return undefined;
  if (event.target instanceof Node && !container.contains(event.target)) {
    return undefined;
  }

  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;

  const rawSelected = sel.toString().trim();
  if (!rawSelected || /[\r\n]/.test(rawSelected)) return null;

  const selectedText = normalizeSelectedTerm(rawSelected);
  if (
    selectedText.length < 1 ||
    selectedText.length > 40 ||
    selectedText.includes("[[") ||
    selectedText.includes("]]")
  ) {
    return null;
  }

  const anchorLineEl = findEnclosingElement(sel.anchorNode, "[data-line-no]");
  const focusLineEl = findEnclosingElement(sel.focusNode, "[data-line-no]");
  if (
    !anchorLineEl ||
    !focusLineEl ||
    anchorLineEl !== focusLineEl ||
    !container.contains(anchorLineEl) ||
    anchorLineEl.dataset.codeLine === "true"
  ) {
    return null;
  }

  const lineNo = Number.parseInt(anchorLineEl.dataset.lineNo ?? "", 10);
  if (!Number.isFinite(lineNo) || lineNo < 1) return null;

  const excerpt = (rawLines[lineNo - 1] ?? selectedText).trim();
  if (quickStashMode && onStashFromSelection) {
    const norm = normalizeTerm(selectedText);
    const matchesCertified =
      norm.length > 0 &&
      existingConcepts.some(
        (c) =>
          normalizeTerm(c.name) === norm ||
          c.aliases.some((alias) => normalizeTerm(alias) === norm),
      );
    if (!matchesCertified) {
      sel.removeAllRanges();
      onCloseHoverCard();
      onStashFromSelection({ text: selectedText, lineNo, excerpt });
      return null;
    }
  }

  const range = sel.getRangeAt(0);
  const domRect = range.getBoundingClientRect();
  if (domRect.width === 0 && domRect.height === 0) return null;

  const containerRect = container.getBoundingClientRect();
  return {
    text: selectedText,
    lineNo,
    excerpt,
    rect: {
      left: domRect.left,
      top: domRect.top,
      right: domRect.right,
      bottom: domRect.bottom,
      width: domRect.width,
      height: domRect.height,
    },
    containerLeft: containerRect.left,
    containerRight: containerRect.right,
  };
}
