import type { SelectionAnchor } from "./SelectionToolbar";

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
