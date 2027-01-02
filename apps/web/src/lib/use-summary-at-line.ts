import { apiClient } from "@/lib/api-client";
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
  /** 自动生成触发开关（`force: false`）。 */
  readonly autoTrigger: boolean;
  /** 允许按需 L0 升级首句兜底简介（无模型留首句，配模升级 L0，绝不覆盖手写）。 */
  readonly allowAutoReplacePrefill?: boolean;
  /** 目标切换时清空未手改的旧预填内容。 */
  readonly clearOnTargetChange?: boolean;
}

interface TargetRequestContext {
  readonly documentId: string;
  readonly lineNo: number;
  readonly targetKey: string;
  readonly libraryGeneration: number;
  readonly libraryId: string | null;
  readonly activeTargetKeyRef: { current: string };
}

interface RequestChannel {
  readonly seqRef: { current: number };
  readonly controllerRef: { current: AbortController | null };
  readonly abort: () => void;
}

function abortChannel(cRef: { current: AbortController | null }, sRef: { current: number }) {
  cRef.current?.abort();
  cRef.current = null;
  sRef.current += 1;
}

function startTrackedRequest(ctx: TargetRequestContext, channel: RequestChannel) {
  channel.abort();
  const seq = channel.seqRef.current;
  const controller = new AbortController();
  channel.controllerRef.current = controller;
  const isValid = () =>
    !controller.signal.aborted &&
    channel.seqRef.current === seq &&
    ctx.activeTargetKeyRef.current === ctx.targetKey &&
    getLibraryGeneration() === ctx.libraryGeneration &&
    getExpectedLibraryId() === ctx.libraryId;
  return { controller, isValid };
}

function executeAvailabilityProbe(
  ctx: TargetRequestContext,
  probeChannel: RequestChannel,
  updateCanRegenerate: (next: boolean) => void,
): void {
  if (
    typeof apiClient.getAiStatus !== "function" ||
    typeof v38ApiClient.getDocumentSummaryAtLine !== "function"
  ) {
    return;
  }

  const { controller, isValid } = startTrackedRequest(ctx, probeChannel);

  // 仅发只读零调模探测：确认对话槽位启用且出处可读，不触发 LLM 且不覆盖草稿
  void Promise.all([
    Promise.resolve().then(() => apiClient.getAiStatus()),
    Promise.resolve().then(() =>
      v38ApiClient.getDocumentSummaryAtLine(ctx.documentId, ctx.lineNo, controller.signal),
    ),
  ])
    .then(([aiStatus, docSummary]) => {
      if (!isValid()) return;
      probeChannel.controllerRef.current = null;
      const chatEnabled = Boolean(
        aiStatus?.models?.some((slot) => slot.task === "chat" && slot.enabled === true),
      );
      const sourceReadable =
        docSummary?.status !== "no_match" && docSummary?.status !== "unauthorized";
      updateCanRegenerate(chatEnabled && sourceReadable);
    })
    .catch((err) => {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (!isValid()) return;
      probeChannel.controllerRef.current = null;
    });
}

function executeGenerateAtLine(params: {
  readonly ctx: TargetRequestContext;
  readonly force: boolean;
  readonly allowReplacePrefill?: boolean;
  readonly requestChannel: RequestChannel;
  readonly abortProbe: () => void;
  readonly summaryDirtyRef: { current: boolean };
  readonly summaryValueRef: { current: string };
  readonly setIsGenerating: (next: boolean) => void;
  readonly updateCanRegenerate: (next: boolean) => void;
  readonly setSummary: (next: string) => void;
}): boolean {
  params.abortProbe();
  const { controller, isValid } = startTrackedRequest(params.ctx, params.requestChannel);
  params.setIsGenerating(true);

  void v38ApiClient
    .generateDocumentSummaryAtLine(
      params.ctx.documentId,
      { line: params.ctx.lineNo, force: params.force },
      { signal: controller.signal },
    )
    .then((res) => {
      if (!isValid()) return;
      params.requestChannel.controllerRef.current = null;
      params.setIsGenerating(false);

      if (res.status === "unauthorized" || res.status === "no_match") {
        params.updateCanRegenerate(false);
        return;
      }
      params.updateCanRegenerate(true);
      if (res.status !== "ready") return;

      const truncated = truncateSummaryText(res.l0);
      if (!truncated || params.summaryDirtyRef.current) return;
      if (
        !params.force &&
        !params.allowReplacePrefill &&
        params.summaryValueRef.current.trim() !== ""
      )
        return;

      params.summaryValueRef.current = truncated;
      params.setSummary(truncated);
    })
    .catch((err) => {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (!isValid()) return;
      params.requestChannel.controllerRef.current = null;
      params.setIsGenerating(false);
      params.updateCanRegenerate(true);
    });

  return true;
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
  allowAutoReplacePrefill = false,
  clearOnTargetChange = false,
}: UseOnDemandSummaryAtLineOptions) {
  const [summary, setSummary] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [canRegenerate, setCanRegenerate] = useState(false);

  const summaryDirtyRef = useRef(false);
  const summaryValueRef = useRef("");
  const canRegenerateResolvedRef = useRef(false);
  const requestSeqRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const probeSeqRef = useRef(0);
  const probeControllerRef = useRef<AbortController | null>(null);
  const autoTriggeredTargetRef = useRef<string | null>(null);

  const libraryGeneration = getLibraryGeneration();
  const libraryId = getExpectedLibraryId();
  const targetKey = `${sessionKey}:${libraryGeneration}:${libraryId ?? ""}:${documentId}:${lineNo ?? ""}`;
  const activeTargetKeyRef = useRef(targetKey);
  activeTargetKeyRef.current = targetKey;

  const updateCanRegenerate = useCallback((next: boolean) => {
    canRegenerateResolvedRef.current = true;
    setCanRegenerate(next);
  }, []);

  const abortInFlight = useCallback(() => {
    abortChannel(controllerRef, requestSeqRef);
    setIsGenerating(false);
  }, []);

  const abortProbe = useCallback(() => {
    abortChannel(probeControllerRef, probeSeqRef);
  }, []);

  const resetAll = useCallback(() => {
    abortInFlight();
    abortProbe();
    summaryDirtyRef.current = false;
    summaryValueRef.current = "";
    canRegenerateResolvedRef.current = false;
    autoTriggeredTargetRef.current = null;
    setSummary("");
    setCanRegenerate(false);
  }, [abortInFlight, abortProbe]);

  useEffect(() => {
    void sessionKey;
    resetAll();
  }, [sessionKey, resetAll]);

  useEffect(() => {
    void targetKey;
    canRegenerateResolvedRef.current = false;
    return () => abortProbe();
  }, [targetKey, abortProbe]);

  const runAvailabilityProbe = useCallback(() => {
    if (!documentId || lineNo === null) return;
    executeAvailabilityProbe(
      { documentId, lineNo, targetKey, libraryGeneration, libraryId, activeTargetKeyRef },
      { seqRef: probeSeqRef, controllerRef: probeControllerRef, abort: abortProbe },
      updateCanRegenerate,
    );
  }, [
    documentId,
    lineNo,
    targetKey,
    libraryGeneration,
    libraryId,
    abortProbe,
    updateCanRegenerate,
  ]);

  const runGenerate = useCallback(
    (force: boolean): boolean => {
      if (!documentId || lineNo === null) return false;
      return executeGenerateAtLine({
        ctx: { documentId, lineNo, targetKey, libraryGeneration, libraryId, activeTargetKeyRef },
        force,
        allowReplacePrefill: allowAutoReplacePrefill,
        requestChannel: { seqRef: requestSeqRef, controllerRef, abort: abortInFlight },
        abortProbe,
        summaryDirtyRef,
        summaryValueRef,
        setIsGenerating,
        updateCanRegenerate,
        setSummary,
      });
    },
    [
      documentId,
      lineNo,
      targetKey,
      allowAutoReplacePrefill,
      libraryGeneration,
      libraryId,
      abortInFlight,
      abortProbe,
      updateCanRegenerate,
    ],
  );

  useEffect(() => {
    if (clearOnTargetChange) {
      abortInFlight();
      abortProbe();
      canRegenerateResolvedRef.current = false;
      setCanRegenerate(false);
      if (!summaryDirtyRef.current && summaryValueRef.current !== "") {
        summaryValueRef.current = "";
        setSummary("");
      }
    }
    if (
      !autoTrigger ||
      !documentId ||
      lineNo === null ||
      summaryDirtyRef.current ||
      (!allowAutoReplacePrefill && summaryValueRef.current.trim() !== "") ||
      autoTriggeredTargetRef.current === targetKey
    ) {
      return;
    }
    autoTriggeredTargetRef.current = targetKey;
    const started = runGenerate(false);
    return () => {
      if (started && controllerRef.current) {
        abortInFlight();
        if (!summaryDirtyRef.current) autoTriggeredTargetRef.current = null;
      }
    };
  }, [
    targetKey,
    autoTrigger,
    allowAutoReplacePrefill,
    clearOnTargetChange,
    documentId,
    lineNo,
    runGenerate,
    abortInFlight,
    abortProbe,
  ]);

  const handleSummaryChange = useCallback(
    (next: string) => {
      const aborted = Boolean(controllerRef.current);
      summaryDirtyRef.current = true;
      summaryValueRef.current = next;
      setSummary(next);
      abortInFlight();
      if (aborted && !canRegenerateResolvedRef.current && !probeControllerRef.current) {
        runAvailabilityProbe();
      }
    },
    [abortInFlight, runAvailabilityProbe],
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
      if (!allowAutoReplacePrefill) abortInFlight();
      summaryValueRef.current = normalized;
      setSummary(normalized);
      return true;
    },
    [abortInFlight, allowAutoReplacePrefill],
  );

  return {
    summary,
    isGenerating,
    canRegenerate,
    setCanRegenerate: updateCanRegenerate,
    handleSummaryChange,
    handleRegenerate,
    applyExternalPrefill,
    isSummaryDirty: () => summaryDirtyRef.current,
    hasSummaryText: () => summaryValueRef.current.trim() !== "",
  };
}
