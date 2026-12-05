/**
 * 容器级指针坐标追踪（M12 小卡悬停展开的「真实移入」判定）：
 * 卡片新出现在静止指针下时（翻页 / 返回态重开弹窗 / 筛选重排），Chromium 会对
 * 指针下的新元素补发 mouseenter——若据此自展开，展开态会随指针位置漂移并干扰
 * 后续点击（E2E 实证）。规则：mouseenter 时若最后一次真实 mousemove 的坐标
 * 已在本卡范围内，视为「卡片移到指针下」而非「指针移到卡上」，不展开。
 */

let lastPointer: { x: number; y: number } | null = null;

export function markPointerMove(x: number, y: number): void {
  lastPointer = { x, y };
}

/** 真实移入判定：最后一次指针坐标在本卡范围之外（或从未记录）才算真实移入。 */
export function isRealPointerEnter(card: HTMLElement): boolean {
  if (!lastPointer) return true;
  const rect = card.getBoundingClientRect();
  const inside =
    lastPointer.x >= rect.left &&
    lastPointer.x <= rect.right &&
    lastPointer.y >= rect.top &&
    lastPointer.y <= rect.bottom;
  return !inside;
}
