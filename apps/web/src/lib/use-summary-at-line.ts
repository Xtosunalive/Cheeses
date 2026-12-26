import { getExpectedLibraryId, getLibraryGeneration } from "@/lib/api-client-core";
import { v38ApiClient } from "@/lib/api-client-v38";
import { MAX_SUMMARY_LENGTH } from "@cheeses/shared";
import { useCallback, useEffect, useRef, useState } from "react";

/** 从数字行号或 `L12` / `L12-L15` 形态定位串提取起始行号。 */
export function extractStartLineFromLocator(lineNo?: number, locator?: string): number | null {
  if (typeof lineNo === "number" && Number.isInteger(lineNo) && lineNo >= 1) {
    return lineNo;
  }
  if (!locator) return null;
  const match = /L(\d+)/i.exec(locator) ?? /^(\d+)$/.exec(locator.trim());
  if (!match) return null;
  const parsed = Number.parseInt(match[1] ?? "", 10);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
}

/** 规范化并截断简介至 `MAX_SUMMARY_LENGTH`。 */
export function truncateSummaryText(raw?: string | null): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "";
  return Array.from(trimmed).slice(0, MAX_SUMMARY_LENGTH).join("");
}

export interface UseOnDemandSummaryAtLineOptions {
  /** 会话隔离键（切库或切换主对象时变更，重置状态与脏标记）。 */
  readonly sessionKey: string;
  readonly documentId: string;
  readonly lineNo: number | null;
  /** 是否允许在当前未手改且简介为空时自动发起 1 次按需生成（`force: false`）。 */
  readonly autoTrigger: boolean;
  /** 同会话内切换目标（文档/行号）时，若未手改则清空旧自动预填内容。 */
  readonly clearOnTargetChange?: boolean;
}

/**
 * 概念简介按需生成状态机（v3.10 W3 共享底座）：
 * - 切库或切主对象（`sessionKey` 变更）时重置草稿、脏标记与在途请求；
 * - 发起 `POST /api/documents/:id/summary-at-line/generate` 并以 `AbortController` + 请求序 + 会话/库四重防串态；
 * - 用户一旦输入（`handleSummaryChange`），立即标记脏并中止在途请求，绝不覆盖手写草稿；
 * - `handleRegenerate` 发送 `force: true` 覆盖简介（重新生成期间用户再次打字同样作废）；
 * - `unauthorized` / `no_match` 时静默留空且隐藏重新生成按钮，`failed` / 网络错误时保留已有草稿。
 */
export function useOnDemandSummaryAtLine({
  sessionKey,
  documentId,
  lineNo,
  autoTrigger,
  clearOnTargetChange = false,
}: UseOnDemandSummaryAtLineOptions) {
  const [summary, setSummary] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [canRegenerate, setCanRegenerate] = useState(false);

  const summaryDirtyRef = useRef(false);
  const summaryValueRef = useRef("");
  const requestSeqRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const autoTriggeredTargetRef = useRef<string | null>(null);

  const libraryGeneration = getLibraryGeneration();
  const libraryId = getExpectedLibraryId();
  const targetKey = `${sessionKey}:${libraryGeneration}:${libraryId ?? ""}:${documentId}:${lineNo ?? ""}`;
  const activeTargetKeyRef = useRef(targetKey);
  activeTargetKeyRef.current = targetKey;

  const abortInFlight = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    requestSeqRef.current += 1;
    setIsGenerating(false);
  }, []);

  const resetAll = useCallback(() => {
    abortInFlight();
    summaryDirtyRef.current = false;
    summaryValueRef.current = "";
    autoTriggeredTargetRef.current = null;
    setSummary("");
    setCanRegenerate(false);
  }, [abortInFlight]);

  useEffect(() => {
    void sessionKey;
    resetAll();
  }, [sessionKey, resetAll]);

  const runGenerate = useCallback(
    (force: boolean): boolean => {
      if (!documentId || lineNo === null) return false;
      abortInFlight();
      const seq = requestSeqRef.current;
      const controller = new AbortController();
      controllerRef.current = controller;
      const expectedTargetKey = targetKey;
      const expectedLibGen = libraryGeneration;
      const expectedLibId = libraryId;

      setIsGenerating(true);

      void v38ApiClient
        .generateDocumentSummaryAtLine(
          documentId,
          { line: lineNo, force },
          { signal: controller.signal },
        )
        .then((res) => {
          if (controller.signal.aborted) return;
          if (requestSeqRef.current !== seq) return;
          if (activeTargetKeyRef.current !== expectedTargetKey) return;
          if (
            getLibraryGeneration() !== expectedLibGen ||
            getExpectedLibraryId() !== expectedLibId
          ) {
            return;
          }
          controllerRef.current = null;
          setIsGenerating(false);

          if (res.status === "unauthorized" || res.status === "no_match") {
            setCanRegenerate(false);
            return;
          }
          setCanRegenerate(true);
          if (res.status !== "ready") return;

          const truncated = truncateSummaryText(res.l0);
          if (!truncated) return;
          if (summaryDirtyRef.current) return;
          if (!force && summaryValueRef.current.trim() !== "") return;

          summaryValueRef.current = truncated;
          setSummary(truncated);
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          if (err instanceof DOMException && err.name === "AbortError") return;
          if (requestSeqRef.current !== seq) return;
          if (activeTargetKeyRef.current !== expectedTargetKey) return;
          if (
            getLibraryGeneration() !== expectedLibGen ||
            getExpectedLibraryId() !== expectedLibId
          ) {
            return;
          }
          controllerRef.current = null;
          setIsGenerating(false);
          setCanRegenerate(true);
        });

      return true;
    },
    [documentId, lineNo, targetKey, libraryGeneration, libraryId, abortInFlight],
  );

  // 目标切换或自动触发条件就绪时按需发起 1 次静默生成
  useEffect(() => {
    if (clearOnTargetChange) {
      abortInFlight();
      setCanRegenerate(false);
      if (!summaryDirtyRef.current && summaryValueRef.current !== "") {
        summaryValueRef.current = "";
        setSummary("");
      }
    }

    if (!autoTrigger || !documentId || lineNo === null) {
      return;
    }
    if (summaryDirtyRef.current || summaryValueRef.current.trim() !== "") {
      return;
    }
    if (autoTriggeredTargetRef.current === targetKey) {
      return;
    }

    autoTriggeredTargetRef.current = targetKey;
    const started = runGenerate(false);

    return () => {
      if (started && controllerRef.current) {
        abortInFlight();
        if (!summaryDirtyRef.current) {
          autoTriggeredTargetRef.current = null;
        }
      }
    };
  }, [targetKey, autoTrigger, clearOnTargetChange, documentId, lineNo, runGenerate, abortInFlight]);

  const handleSummaryChange = useCallback(
    (next: string) => {
      summaryDirtyRef.current = true;
      summaryValueRef.current = next;
      setSummary(next);
      abortInFlight();
    },
    [abortInFlight],
  );

  const handleRegenerate = useCallback(() => {
    if (!documentId || lineNo === null) return;
    summaryDirtyRef.current = false;
    runGenerate(true);
  }, [documentId, lineNo, runGenerate]);

  const applyExternalPrefill = useCallback(
    (rawSummary?: string | null) => {
      const normalized = truncateSummaryText(rawSummary);
      if (!normalized) return false;
      if (summaryDirtyRef.current || summaryValueRef.current.trim() !== "") return false;
      abortInFlight();
      summaryValueRef.current = normalized;
      setSummary(normalized);
      return true;
    },
    [abortInFlight],
  );

  return {
    summary,
    isGenerating,
    canRegenerate,
    setCanRegenerate,
    handleSummaryChange,
    handleRegenerate,
    applyExternalPrefill,
    isSummaryDirty: () => summaryDirtyRef.current,
    hasSummaryText: () => summaryValueRef.current.trim() !== "",
  };
}
