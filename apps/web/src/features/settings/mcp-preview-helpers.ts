import { getLibraryGeneration } from "@/lib/api-client-core";
import { queryKeys } from "@/lib/query-keys";
import type {
  ContextLayerDetailLevel,
  GetAccessPolicyResponse,
  GetSettingsResponse,
  McpPreviewQueryResponse,
  McpSearchMemoryOutput,
  PassageSearchDegradedReason,
} from "@cheeses/shared";
import type { useQueryClient } from "@tanstack/react-query";
import { Button, Input, Segmented } from "antd";
import { Search } from "lucide-react";
import {
  type ComponentProps,
  type MutableRefObject,
  createElement,
  useCallback,
  useEffect,
  useRef,
} from "react";
import { buildMemoryCardKey } from "./McpMemoryResultList";
import type { McpReturnSnapshot } from "./mcp-return-state-pure";

export type TestMode = "all" | "passage" | "concept";
export const DEGRADED_WARNING_REASONS = new Set<PassageSearchDegradedReason>([
  "embedding_endpoint_unreachable",
  "embedding_endpoint_timeout",
  "embedding_endpoint_error",
  "embedding_pii_blocked",
]);

export function serializeExposure(
  data: GetAccessPolicyResponse | undefined,
  dataUpdatedAt: number,
): string | null {
  if (!data) return null;
  const pe = data.access_policy?.passage_exposure;
  const domains = [...(data.access_policy?.mcp_exposure?.allowed_domain_ids ?? [])]
    .sort()
    .join("|");
  return `${dataUpdatedAt}:${pe?.enabled ? 1 : 0}:${[...(pe?.allowed_dir_prefixes ?? [])].sort().join("|")}::${domains}`;
}

export function serializeIgnorePaths(
  settings: GetSettingsResponse | null | undefined,
): string | null {
  if (!settings) return null;
  const ignores = (settings.ignore_paths ?? []).map((i) => `${i.source_root}:${i.path_prefix}`);
  return Array.from(new Set(ignores)).sort().join("|");
}

export function resolvePassageEmptyDescription(result: McpPreviewQueryResponse | null): string {
  return result && (!result.enabled || result.allowed_dir_prefixes.length === 0)
    ? "当前未开放任何目录，外部助手返回无结果"
    : "当前授权范围内无匹配结果";
}

export function McpTestToolbar(p: {
  readonly mode: TestMode;
  readonly queryInput: string;
  readonly detailLevel: ContextLayerDetailLevel;
  readonly isBusy: boolean;
  readonly disabled: boolean;
  readonly onQueryChange: (val: string) => void;
  readonly onLevelChange: (next: ContextLayerDetailLevel) => void;
  readonly onSubmit: () => void;
}) {
  return createElement(
    "div",
    { className: "flex flex-wrap items-center gap-2" },
    createElement(Input, {
      allowClear: true,
      disabled: p.disabled,
      value: p.queryInput,
      onChange: (e) => p.onQueryChange(e.target.value),
      onPressEnter: () => !p.disabled && p.onSubmit(),
      prefix: createElement(Search),
      className: "max-w-sm flex-1",
      placeholder:
        p.mode === "concept"
          ? "输入问题测试概念匹配"
          : p.mode === "all"
            ? "输入问题，预览 AI 助手能查到的笔记内容"
            : "输入关键词测试检索结果",
      "aria-label": "检索测试查询词",
      "data-testid": "mcp-preview-query-input",
    }),
    p.mode === "passage"
      ? createElement(Segmented, {
          disabled: p.disabled,
          value: p.detailLevel,
          onChange: (v: unknown) => p.onLevelChange(v as ContextLayerDetailLevel),
          options: [
            { label: "摘要", value: "l0" },
            { label: "要点", value: "l1" },
            { label: "原文", value: "l2" },
          ],
          "data-testid": "mcp-preview-detail-level",
        } as unknown as ComponentProps<typeof Segmented>)
      : null,
    createElement(
      Button,
      {
        type: "primary",
        loading: p.isBusy,
        disabled: p.disabled,
        onClick: p.onSubmit,
        "data-testid": "btn-mcp-preview-search",
      },
      "测试检索",
    ),
  );
}

export function useResetPreviewOnScopeChange(
  queryClient: ReturnType<typeof useQueryClient>,
  exposureFingerprint: string | null,
  ignorePathsFingerprint: string | null,
  isPolicySaving: boolean,
  resetPreviewState: () => void,
  abortRef: MutableRefObject<AbortController | null>,
) {
  const generationRef = useRef<number>(getLibraryGeneration());
  const exposureRef = useRef<string | null>(exposureFingerprint);
  const ignorePathsRef = useRef<string | null>(ignorePathsFingerprint);
  const prevSavingRef = useRef<boolean>(isPolicySaving);
  useEffect(() => {
    if (isPolicySaving || prevSavingRef.current !== isPolicySaving) resetPreviewState();
    prevSavingRef.current = isPolicySaving;
  }, [isPolicySaving, resetPreviewState]);
  useEffect(() => {
    const exposureChanged =
      exposureFingerprint !== null &&
      exposureRef.current !== null &&
      exposureRef.current !== exposureFingerprint;
    const ignoresChanged =
      ignorePathsFingerprint !== null &&
      ignorePathsRef.current !== null &&
      ignorePathsRef.current !== ignorePathsFingerprint;
    if (exposureChanged || ignoresChanged) resetPreviewState();
    if (exposureFingerprint !== null) exposureRef.current = exposureFingerprint;
    if (ignorePathsFingerprint !== null) ignorePathsRef.current = ignorePathsFingerprint;
  }, [exposureFingerprint, ignorePathsFingerprint, resetPreviewState]);
  useEffect(() => {
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      const currentGen = getLibraryGeneration();
      if (
        currentGen !== generationRef.current ||
        (event?.query?.queryKey?.[0] === "libraries" && event.type === "removed")
      ) {
        generationRef.current = currentGen;
        const { data: policyData, dataUpdatedAt = 0 } =
          queryClient.getQueryState<GetAccessPolicyResponse>(queryKeys.accessPolicy) ?? {};
        const settingsData = queryClient.getQueryState<GetSettingsResponse | null>(
          queryKeys.settings,
        )?.data;
        exposureRef.current = serializeExposure(policyData, dataUpdatedAt);
        ignorePathsRef.current = serializeIgnorePaths(settingsData);
        resetPreviewState();
      }
    });
    return () => {
      unsubscribe();
      abortRef.current?.abort();
    };
  }, [queryClient, resetPreviewState, abortRef]);
}

export function useGuardedRunner(
  setLoading: (loading: boolean) => void,
  setError: (err: unknown) => void,
) {
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const cancelPending = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    seqRef.current += 1;
  }, []);

  const runGuarded = useCallback(
    async <T>(
      task: (signal: AbortSignal) => Promise<T>,
      onSuccess: (res: T) => void,
      onErrorClear: () => void,
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const reqSeq = ++seqRef.current;
      const reqGen = getLibraryGeneration();
      const isStale = () =>
        controller.signal.aborted || seqRef.current !== reqSeq || getLibraryGeneration() !== reqGen;
      setLoading(true);
      setError(null);
      try {
        const res = await task(controller.signal);
        if (!isStale()) onSuccess(res);
      } catch (err) {
        if (!isStale()) {
          onErrorClear();
          setError(err);
        }
      } finally {
        if (!controller.signal.aborted && seqRef.current === reqSeq) setLoading(false);
      }
    },
    [setLoading, setError],
  );
  return { abortRef, cancelPending, runGuarded };
}

export type PreviewRestoreTarget = {
  mode: "all" | "passage";
  scrollTop: number;
  targetPassageId: string;
};

function focusRestoredPreviewTarget(restore: PreviewRestoreTarget, hit: boolean): void {
  const scrollEl = document.querySelector<HTMLElement>('[data-testid="settings-content-scroll"]');
  if (scrollEl) scrollEl.scrollTop = restore.scrollTop;
  if (!hit) {
    document.querySelector<HTMLElement>('[data-testid="mcp-preview-query-card"]')?.focus({
      preventScroll: true,
    });
    return;
  }
  const el =
    restore.mode === "all"
      ? Array.from(document.querySelectorAll<HTMLElement>("[data-memory-open-key]")).find(
          (node) => node.dataset.memoryOpenKey === restore.targetPassageId,
        )
      : document.querySelector<HTMLElement>(
          `[data-testid="mcp-preview-open-${restore.targetPassageId}"]`,
        );
  (el ?? document.querySelector<HTMLElement>('[data-testid="mcp-preview-query-card"]'))?.focus({
    preventScroll: true,
  });
}

export function useMcpPreviewReturnRestore(params: {
  readonly snap: McpReturnSnapshot | null | undefined;
  readonly policyReady: boolean;
  readonly policyError: unknown;
  readonly isPolicyError: boolean;
  readonly memoryResult: McpSearchMemoryOutput | null;
  readonly passageResult: McpPreviewQueryResponse | null;
  readonly pendingRestoreScrollRef: MutableRefObject<PreviewRestoreTarget | null>;
  readonly onReturnConsumed?: () => void;
  readonly resetPreviewState: () => void;
  readonly clearResults: () => void;
  readonly applyRestoredQuery: (
    mode: "all" | "passage",
    input: string,
    level: ContextLayerDetailLevel,
  ) => void;
  readonly setError: (err: unknown) => void;
  readonly setRestoredFocusId: (id: string | null) => void;
  readonly runSearch: (
    rawQuery: string,
    level: ContextLayerDetailLevel,
    targetMode: TestMode,
  ) => void;
}) {
  const consumedSnapshotRef = useRef<McpReturnSnapshot | null>(null);
  const {
    snap,
    policyReady,
    policyError,
    isPolicyError,
    memoryResult,
    passageResult,
    pendingRestoreScrollRef,
    onReturnConsumed,
    resetPreviewState,
    clearResults,
    applyRestoredQuery,
    setError,
    setRestoredFocusId,
    runSearch,
  } = params;

  const consumePendingReturn = useCallback(() => {
    if (snap && consumedSnapshotRef.current !== snap) {
      consumedSnapshotRef.current = snap;
      onReturnConsumed?.();
    }
  }, [snap, onReturnConsumed]);

  useEffect(() => {
    if (!snap) {
      consumedSnapshotRef.current = null;
      return;
    }
    if (consumedSnapshotRef.current === snap || !policyReady) return;
    const targetMode: "all" | "passage" = snap.mode ?? "passage";
    if (isPolicyError) {
      resetPreviewState();
      applyRestoredQuery(targetMode, snap.queryInput, snap.detailLevel);
      setError(policyError);
      return;
    }
    consumedSnapshotRef.current = snap;
    onReturnConsumed?.();
    applyRestoredQuery(targetMode, snap.queryInput, snap.detailLevel);
    clearResults();
    pendingRestoreScrollRef.current = {
      mode: targetMode,
      scrollTop: snap.scrollTop,
      targetPassageId: snap.targetPassageId,
    };
    runSearch(snap.submittedQuery, snap.detailLevel, targetMode);
  }, [
    snap,
    policyReady,
    isPolicyError,
    policyError,
    onReturnConsumed,
    resetPreviewState,
    clearResults,
    applyRestoredQuery,
    setError,
    pendingRestoreScrollRef,
    runSearch,
  ]);

  useEffect(() => {
    const restore = pendingRestoreScrollRef.current;
    if (!restore) return;
    if (restore.mode === "all") {
      if (!memoryResult) return;
      pendingRestoreScrollRef.current = null;
      const hit = memoryResult.items.some(
        (card) => buildMemoryCardKey(card) === restore.targetPassageId,
      );
      setRestoredFocusId(hit ? restore.targetPassageId : null);
      focusRestoredPreviewTarget(restore, hit);
      return;
    }
    if (!passageResult) return;
    pendingRestoreScrollRef.current = null;
    const hit = passageResult.items.some((i) => i.passage_id === restore.targetPassageId);
    setRestoredFocusId(hit ? restore.targetPassageId : null);
    focusRestoredPreviewTarget(restore, hit);
  }, [passageResult, memoryResult, pendingRestoreScrollRef, setRestoredFocusId]);

  return { consumePendingReturn };
}
