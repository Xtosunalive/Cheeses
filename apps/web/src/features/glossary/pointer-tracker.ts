/**
 * 容器级指针坐标追踪（M12 小卡悬停展开的「真实移入」判定）：
 * 卡片新出现在静止指针下时（翻页 / 返回态重开弹窗 / 筛选重排），Chromium 会对
 * 指针下的新元素补发 mouseenter——若据此自展开，展开态会随指针位置漂移并干扰
 * 后续点击（E2E 实证）。规则：mouseenter 时若最后一次真实 mousemove 的坐标
 * 已在本卡范围内，视为「卡片移到指针下」而非「指针移到卡上」，不展开。
 */

let lastPointer: { x: number; y: number } | null = null;
let installed = false;

/**
 * 在 window 级监听真实 mousemove（幂等挂载）——容器级监听会在指针移出容器后
 * 停止更新坐标，残留的旧坐标会把之后真实移入的悬停误判为「卡片移到指针下」，
 * 导致悬停不展开（E2E/真机实证）。
 */
export function installPointerTracker(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener(
    "mousemove",
    (event) => {
      lastPointer = { x: event.clientX, y: event.clientY };
    },
    { passive: true },
  );
}

/** 真实移入判定：最后一次指针坐标在本卡范围之外（或从未记录）才算真实移入。
 * 零尺寸盒（happy-dom 未布局 / 隐藏态）不构成「在卡内」，一律视为真实移入。 */
export function isRealPointerEnter(card: HTMLElement): boolean {
  if (!lastPointer) return true;
  const rect = card.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return true;
  const inside =
    lastPointer.x >= rect.left &&
    lastPointer.x <= rect.right &&
    lastPointer.y >= rect.top &&
    lastPointer.y <= rect.bottom;
  return !inside;
}
