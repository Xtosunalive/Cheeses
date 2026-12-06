import { normalizeTerm } from "@cheeses/shared";
import { type RefObject, useEffect } from "react";
import type { ExistingConceptOption, SelectionAnchor } from "./SelectionToolbar";

export interface ToolbarPlacement {
  /** Side of the selection the toolbar docks to */
  placement: "right" | "left";
  left: number;
  top: number;
  caretOffsetY: number;
}

/**
 * Side-aligned placement (right side by default, flips to left side if right
 * space is insufficient). Avoids occupying the top-of-selection slot commonly
 * used by desktop AI assistants (PopClip / Doubao / etc.).
 */
export function computeToolbarPlacement(
  anchor: SelectionAnchor,
  estimatedWidth: number,
  verticalOffsetPx: number,
  estimatedHeight: number,
): ToolbarPlacement {
  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1440;
  const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 900;
  const horizontalGap = 12;

  const rightSpace = viewportWidth - 12 - (anchor.rect.right + horizontalGap);
  const leftSpace = anchor.rect.left - horizontalGap - 12;

  const placement: "right" | "left" =
    rightSpace >= estimatedWidth || rightSpace >= leftSpace ? "right" : "left";

  const rawLeft =
    placement === "right"
      ? Math.min(anchor.rect.right + horizontalGap, viewportWidth - estimatedWidth - 12)
      : Math.max(12, anchor.rect.left - horizontalGap - estimatedWidth);

  const selectionCenterY = anchor.rect.top + Math.max(anchor.rect.height, 20) / 2;
  const rawTop = selectionCenterY - verticalOffsetPx;
  const clampedTop = Math.max(
    60,
    Math.min(Math.max(60, viewportHeight - estimatedHeight - 16), rawTop),
  );
  const caretOffsetY = Math.max(14, Math.min(estimatedHeight - 14, selectionCenterY - clampedTop));

  return { placement, left: rawLeft, top: clampedTop, caretOffsetY };
}

export function buildToolbarCaretStyle(
  placement: "right" | "left",
  caretOffsetY: number,
  borderColor: string,
) {
  return placement === "right"
    ? {
        left: -5,
        top: caretOffsetY,
        transform: "translateY(-50%) rotate(45deg)",
        borderLeft: `1px solid ${borderColor}`,
        borderBottom: `1px solid ${borderColor}`,
      }
    : {
        right: -5,
        top: caretOffsetY,
        transform: "translateY(-50%) rotate(45deg)",
        borderRight: `1px solid ${borderColor}`,
        borderTop: `1px solid ${borderColor}`,
      };
}

/** 按主词优先、别名其次匹配已确认概念，供划词工具条消歧与分流。 */
export function findMatchedExistingConcepts(
  selectedText: string,
  existingConcepts: readonly ExistingConceptOption[],
): ExistingConceptOption[] {
  const norm = normalizeTerm(selectedText);
  if (!norm) return [];
  const byName: ExistingConceptOption[] = [];
  const byAlias: ExistingConceptOption[] = [];
  for (const concept of existingConcepts) {
    if (normalizeTerm(concept.name) === norm) {
      byName.push(concept);
    } else if (concept.aliases.some((alias) => normalizeTerm(alias) === norm)) {
      byAlias.push(concept);
    }
  }
  return [...byName, ...byAlias];
}

/** Esc / 外部点击 / 滚动 / 视口缩放关闭划词工具条（展开联选面板或消歧列表时豁免滚动）。 */
export function useSelectionToolbarDismiss(params: {
  readonly active: boolean;
  readonly lockScroll: boolean;
  readonly toolbarRef: RefObject<HTMLDivElement | null>;
  readonly onClose: () => void;
}) {
  const { active, lockScroll, toolbarRef, onClose } = params;
  useEffect(() => {
    if (!active) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        window.getSelection()?.removeAllRanges();
        onClose();
      }
    };
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (toolbarRef.current?.contains(target)) return;
      if (target.closest(".ant-select-dropdown")) return;
      onClose();
    };
    const handleScroll = (event: Event) => {
      if (lockScroll) return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        if (target.closest(".ant-select-dropdown")) return;
        if (toolbarRef.current?.contains(target)) return;
      }
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("mousedown", handleMouseDown, true);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("mousedown", handleMouseDown, true);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", onClose);
    };
  }, [active, lockScroll, toolbarRef, onClose]);
}
