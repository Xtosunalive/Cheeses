import {
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

/**
 * 悬停与点击固定概念浮卡状态机（1:1 移植 MoonBeam App.tsx:227-250 + 用户拍板裁决）：
 * - 悬停 `[data-concept-key]`：120ms 防抖开启（快速扫过正文不乱闪）；
 * - 移出标注词或浮卡：180ms 延时关闭；移入浮卡或回到标注词立刻 `cancelHoverClose`；
 * - 点击已标注概念词（无活动选区）：0ms 立即显示并置 `pinned = true`，移出不再自动关闭，
 *   直到点击外部、按 Esc、点关闭按钮或动作完成；
 * - 互斥护栏：存在活动文本选区或 `hasSelectionAnchor` 时严禁弹出并立刻收起。
 */

export const HOVER_OPEN_DELAY_MS = 120;
export const HOVER_CLOSE_DELAY_MS = 180;

interface HoverAnchorRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface ConceptHoverTarget {
  readonly entityKey: string;
  readonly kind: "certified" | "pending";
  readonly ref: string;
  readonly lineNo: number;
  readonly rect: HoverAnchorRect;
  readonly pinned: boolean;
}

function parseEntityKey(entityKey: string): { kind: "certified" | "pending"; ref: string } | null {
  if (entityKey.startsWith("certified::")) {
    const ref = entityKey.slice("certified::".length);
    return ref ? { kind: "certified", ref } : null;
  }
  if (entityKey.startsWith("pending::")) {
    const ref = entityKey.slice("pending::".length);
    return ref ? { kind: "pending", ref } : null;
  }
  return null;
}

function readPillTarget(rawTarget: EventTarget | null): Omit<ConceptHoverTarget, "pinned"> | null {
  if (!(rawTarget instanceof HTMLElement)) return null;
  const pill = rawTarget.closest<HTMLElement>("[data-concept-key]");
  if (!pill) return null;
  const entityKey = pill.dataset.conceptKey;
  if (!entityKey) return null;
  const parsed = parseEntityKey(entityKey);
  if (!parsed) return null;
  const lineEl = pill.closest<HTMLElement>("[data-line-no]");
  const lineNo = Number.parseInt(lineEl?.dataset.lineNo ?? "", 10);
  if (!Number.isFinite(lineNo) || lineNo < 1) return null;
  const domRect = pill.getBoundingClientRect();
  return {
    entityKey,
    kind: parsed.kind,
    ref: parsed.ref,
    lineNo,
    rect: {
      left: domRect.left,
      top: domRect.top,
      right: domRect.right,
      bottom: domRect.bottom,
    },
  };
}

function hasActiveTextSelection(): boolean {
  const sel = window.getSelection();
  return Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
}

/** 浮卡消隐监听（Esc / 外部点击 / 滚动关闭；M41 增补程序化滚动豁免，纯拆出主状态机）。 */
function useCardDismissListeners(
  target: ConceptHoverTarget | null,
  closeCard: () => void,
  programmaticScrollUntilRef: { readonly current: number },
) {
  useEffect(() => {
    if (!target) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeCard();
      }
    };
    const handleMouseDown = (event: MouseEvent) => {
      const el = event.target as HTMLElement | null;
      if (!el) return;
      if (el.closest('[data-testid="concept-hover-card"]')) return;
      if (el.closest(".ant-popover")) return;
      if (el.closest("[data-concept-key]")) return;
      closeCard();
    };
    const handleScroll = (event: Event) => {
      const el = event.target;
      if (el instanceof HTMLElement && el.closest('[data-testid="concept-hover-card"]')) {
        return;
      }
      if (Date.now() < programmaticScrollUntilRef.current) {
        return;
      }
      closeCard();
    };
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("mousedown", handleMouseDown, true);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("mousedown", handleMouseDown, true);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [target, closeCard, programmaticScrollUntilRef]);
}

export function useConceptHoverCard(options: {
  readonly enabled: boolean;
  readonly hasSelectionAnchor: boolean;
}) {
  const [target, setTarget] = useState<ConceptHoverTarget | null>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const pendingKeyRef = useRef<string | null>(null);
  const targetRef = useRef<ConceptHoverTarget | null>(null);
  targetRef.current = target;
  // 程序化滚动豁免窗口：侧栏定位 / 行号跳转的 scrollIntoView 不视为用户滚动，
  // 避免「点击概念词 → 平滑滚动落定」链路把刚固定的浮卡立刻关闭（M41 验收修订）。
  const programmaticScrollUntilRef = useRef(0);

  const clearOpenTimer = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    pendingKeyRef.current = null;
  }, []);

  const cancelHoverClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const closeCard = useCallback(() => {
    clearOpenTimer();
    cancelHoverClose();
    setTarget(null);
  }, [clearOpenTimer, cancelHoverClose]);

  const scheduleHoverClose = useCallback(() => {
    clearOpenTimer();
    if (targetRef.current?.pinned) {
      return;
    }
    cancelHoverClose();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setTarget((prev) => (prev?.pinned ? prev : null));
    }, HOVER_CLOSE_DELAY_MS);
  }, [clearOpenTimer, cancelHoverClose]);

  // 划词工具条出现或禁用时立即关闭浮卡，防双浮层互挡
  useEffect(() => {
    if (!options.enabled || options.hasSelectionAnchor) {
      closeCard();
    }
  }, [options.enabled, options.hasSelectionAnchor, closeCard]);

  // Esc / 滚动 / 外部点击关闭（监听装配见 useCardDismissListeners）
  useCardDismissListeners(target, closeCard, programmaticScrollUntilRef);

  // 卸载清理定时器
  useEffect(
    () => () => {
      clearOpenTimer();
      cancelHoverClose();
    },
    [clearOpenTimer, cancelHoverClose],
  );

  const handleContainerMouseMove = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!options.enabled || options.hasSelectionAnchor || hasActiveTextSelection()) {
        clearOpenTimer();
        return;
      }
      if (
        event.target instanceof HTMLElement &&
        event.target.closest('[data-testid="concept-hover-card"]')
      ) {
        cancelHoverClose();
        return;
      }
      const next = readPillTarget(event.target);
      if (!next) {
        clearOpenTimer();
        if (targetRef.current && !targetRef.current.pinned && closeTimerRef.current === null) {
          scheduleHoverClose();
        }
        return;
      }

      cancelHoverClose();
      const current = targetRef.current;
      // 固定态下悬停其他词不抢焦点；只有点其他词或关闭后才切走
      if (current?.pinned) {
        return;
      }
      const nextSig = `${next.entityKey}@${next.lineNo}`;
      if (current && `${current.entityKey}@${current.lineNo}` === nextSig) {
        return;
      }
      if (pendingKeyRef.current === nextSig) {
        return;
      }
      clearOpenTimer();
      pendingKeyRef.current = nextSig;
      openTimerRef.current = window.setTimeout(() => {
        openTimerRef.current = null;
        pendingKeyRef.current = null;
        if (hasActiveTextSelection()) return;
        setTarget({ ...next, pinned: false });
      }, HOVER_OPEN_DELAY_MS);
    },
    [
      options.enabled,
      options.hasSelectionAnchor,
      clearOpenTimer,
      cancelHoverClose,
      scheduleHoverClose,
    ],
  );

  const handleContainerMouseLeave = useCallback(() => {
    scheduleHoverClose();
  }, [scheduleHoverClose]);

  const pinConceptFromClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!options.enabled || options.hasSelectionAnchor || hasActiveTextSelection()) {
        return;
      }
      const next = readPillTarget(event.target);
      if (!next) return;
      clearOpenTimer();
      cancelHoverClose();
      setTarget({ ...next, pinned: true });
    },
    [options.enabled, options.hasSelectionAnchor, clearOpenTimer, cancelHoverClose],
  );

  /**
   * 侧栏清单联动固定（M41 验收修订）：正文行内查找概念词药丸并立即固定浮卡。
   * 滚动定位完成后再调用（rect 需取最终位置）；找不到该行该词时返回 false，仅保留正文高亮。
   */
  const pinConceptByPill = useCallback(
    (pill: HTMLElement): boolean => {
      if (!options.enabled || options.hasSelectionAnchor) return false;
      const fakeTarget = readPillTarget(pill);
      if (!fakeTarget) return false;
      clearOpenTimer();
      cancelHoverClose();
      setTarget({ ...fakeTarget, pinned: true });
      return true;
    },
    [options.enabled, options.hasSelectionAnchor, clearOpenTimer, cancelHoverClose],
  );

  const beginProgrammaticScroll = useCallback(() => {
    programmaticScrollUntilRef.current = Date.now() + 1200;
  }, []);

  return {
    hoverTarget: target,
    beginProgrammaticScroll,
    closeCard,
    cancelHoverClose,
    scheduleHoverClose,
    handleContainerMouseMove,
    handleContainerMouseLeave,
    pinConceptFromClick,
    pinConceptByPill,
  };
}
