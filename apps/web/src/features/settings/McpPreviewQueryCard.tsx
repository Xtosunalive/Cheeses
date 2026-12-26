import { buildAppTheme } from "@/lib/antd-theme";
import { apiClient } from "@/lib/api-client";
import { v38ApiClient } from "@/lib/api-client-v38";
import { queryKeys } from "@/lib/query-keys";
import type {
  CheckAnswerableResponse,
  ContextLayerDetailLevel,
  McpPreviewQueryResponse,
} from "@cheeses/shared";
import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, ConfigProvider, Segmented, theme } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { McpConceptCheckSection } from "./McpConceptCheckSection";
import { PreviewCardAlert, PreviewResultsBody } from "./McpPreviewResultList";
import {
  DEGRADED_WARNING_REASONS,
  McpTestToolbar,
  type TestMode,
  resolvePassageEmptyDescription,
  serializeExposure,
  serializeIgnorePaths,
  useGuardedRunner,
  useResetPreviewOnScopeChange,
} from "./mcp-preview-helpers";
import type { McpReturnSnapshot } from "./mcp-return-state-pure";

export interface McpOpenPassageTarget {
  readonly documentId: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly passageId: string;
  readonly queryInput: string;
  readonly submittedQuery: string;
  readonly detailLevel: ContextLayerDetailLevel;
}

export interface McpPreviewQueryCardProps {
  readonly onOpenPassageDocument?: (target: McpOpenPassageTarget) => void;
  readonly focusedPassageId?: string | null;
  readonly pendingReturnSnapshot?: McpReturnSnapshot | null;
  readonly onReturnConsumed?: () => void;
}

type RestoreTarget = { scrollTop: number; targetPassageId: string };

function useMcpPreviewController(props: McpPreviewQueryCardProps) {
  const queryClient = useQueryClient();
  const [q, setQ] = useState({
    mode: "passage" as TestMode,
    input: "",
    level: "l1" as ContextLayerDetailLevel,
    submitted: "",
  });
  const [loading, setLoading] = useState(false);
  const [passageResult, setPassageResult] = useState<McpPreviewQueryResponse | null>(null);
  const [conceptResult, setConceptResult] = useState<CheckAnswerableResponse | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [restoredFocusId, setRestoredFocusId] = useState<string | null>(null);
  const pendingRestoreScrollRef = useRef<RestoreTarget | null>(null);
  const consumedSnapshotRef = useRef<McpReturnSnapshot | null>(null);
  const isPolicySaving = useIsMutating({ mutationKey: ["mcp-access-policy-mutation"] }) > 0;
  const policyQ = useQuery({
    queryKey: queryKeys.accessPolicy,
    queryFn: apiClient.getAccessPolicy,
  });
  const settingsQ = useQuery({
    queryKey: queryKeys.settings,
    queryFn: async () => (await apiClient.getSettings?.()) ?? null,
  });
  const { abortRef, cancelPending, runGuarded } = useGuardedRunner(setLoading, setError);
  const resetPreviewState = useCallback(() => {
    cancelPending();
    pendingRestoreScrollRef.current = null;
    setRestoredFocusId(null);
    setQ((prev) => ({ ...prev, submitted: "" }));
    setLoading(false);
    setPassageResult(null);
    setConceptResult(null);
    setError(null);
  }, [cancelPending]);
  useResetPreviewOnScopeChange(
    queryClient,
    serializeExposure(policyQ.data, policyQ.dataUpdatedAt),
    serializeIgnorePaths(settingsQ.data),
    isPolicySaving,
    resetPreviewState,
    abortRef,
  );
  const runSearch = useCallback(
    (rawQuery: string, level: ContextLayerDetailLevel, targetMode: TestMode) => {
      const trimmed = rawQuery.trim();
      if (!trimmed) return;
      setQ((prev) => ({ ...prev, submitted: trimmed }));
      if (targetMode === "concept") {
        void runGuarded(
          (signal) => apiClient.checkAnswerable({ question: trimmed }, { signal }),
          setConceptResult,
          () => setConceptResult(null),
        );
        return;
      }
      void runGuarded(
        (signal) =>
          v38ApiClient.previewMcpQuery(
            { query: trimmed, detail_level: level, limit: 10, offset: 0 },
            { signal },
          ),
        setPassageResult,
        () => {
          setPassageResult(null);
          pendingRestoreScrollRef.current = null;
          setRestoredFocusId(null);
        },
      );
    },
    [runGuarded],
  );
  const policyReady =
    policyQ.isFetchedAfterMount &&
    !policyQ.isFetching &&
    settingsQ.isFetchedAfterMount &&
    !settingsQ.isFetching &&
    !isPolicySaving;
  const snap = props.pendingReturnSnapshot;
  const consumePendingReturn = useCallback(() => {
    if (snap && consumedSnapshotRef.current !== snap) {
      consumedSnapshotRef.current = snap;
      props.onReturnConsumed?.();
    }
  }, [snap, props.onReturnConsumed]);
  useEffect(() => {
    if (!snap) {
      consumedSnapshotRef.current = null;
      return;
    }
    if (consumedSnapshotRef.current === snap || !policyReady) return;
    if (policyQ.isError) {
      resetPreviewState();
      setQ((prev) => ({
        ...prev,
        mode: "passage",
        input: snap.queryInput,
        level: snap.detailLevel,
      }));
      setError(policyQ.error);
      return;
    }
    consumedSnapshotRef.current = snap;
    props.onReturnConsumed?.();
    setQ((prev) => ({ ...prev, mode: "passage", input: snap.queryInput, level: snap.detailLevel }));
    setPassageResult(null);
    pendingRestoreScrollRef.current = {
      scrollTop: snap.scrollTop,
      targetPassageId: snap.targetPassageId,
    };
    runSearch(snap.submittedQuery, snap.detailLevel, "passage");
  }, [
    snap,
    policyReady,
    policyQ.isError,
    policyQ.error,
    props.onReturnConsumed,
    resetPreviewState,
    runSearch,
  ]);
  useEffect(() => {
    const restore = pendingRestoreScrollRef.current;
    if (!passageResult || !restore) return;
    pendingRestoreScrollRef.current = null;
    const scrollEl = document.querySelector<HTMLElement>('[data-testid="settings-content-scroll"]');
    if (scrollEl) scrollEl.scrollTop = restore.scrollTop;
    const hit = passageResult.items.some((i) => i.passage_id === restore.targetPassageId);
    setRestoredFocusId(hit ? restore.targetPassageId : null);
    const selector = hit
      ? `[data-testid="mcp-preview-open-${restore.targetPassageId}"]`
      : '[data-testid="mcp-preview-query-card"]';
    document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  }, [passageResult]);
  return {
    ...q,
    setQ,
    loading,
    passageResult,
    conceptResult,
    error,
    isPolicySaving,
    resetPreviewState,
    runSearch,
    retryPassage: () =>
      policyQ.isError
        ? void policyQ.refetch()
        : runSearch(q.submitted || q.input, q.level, "passage"),
    submitSearch: () => {
      if (isPolicySaving) return;
      if (policyQ.isError) consumePendingReturn();
      runSearch(q.input, q.level, q.mode);
    },
    switchMode: (nextMode: TestMode) => {
      if (policyQ.isError) consumePendingReturn();
      setQ((prev) => ({ ...prev, mode: nextMode }));
      resetPreviewState();
    },
    activeFocusedPassageId: props.focusedPassageId ?? restoredFocusId,
  };
}

function McpPreviewQueryCardInner(props: McpPreviewQueryCardProps) {
  const { token } = theme.useToken();
  const c = useMcpPreviewController(props);
  const {
    mode,
    input,
    level,
    submitted,
    passageResult,
    error,
    loading,
    conceptResult,
    isPolicySaving,
  } = c;

  return (
    <Card
      size="small"
      title="检索测试"
      tabIndex={-1}
      style={{ backgroundColor: token.colorBgElevated, borderColor: token.colorBorderSecondary }}
      extra={
        <Segmented<TestMode>
          size="small"
          value={mode}
          onChange={c.switchMode}
          options={[
            { label: "片段", value: "passage" },
            { label: "概念", value: "concept" },
          ]}
          aria-label="测试模式切换"
          data-testid="mcp-test-mode-switch"
        />
      }
      data-testid="mcp-preview-query-card"
    >
      <div className="space-y-3">
        <McpTestToolbar
          mode={mode}
          queryInput={input}
          detailLevel={level}
          isBusy={loading}
          disabled={isPolicySaving}
          onQueryChange={(value) => {
            c.setQ((prev) => ({ ...prev, input: value }));
            if (value.trim() === "") c.resetPreviewState();
          }}
          onLevelChange={(next) => {
            c.setQ((prev) => ({ ...prev, level: next }));
            if (mode === "passage" && submitted !== "") c.runSearch(submitted, next, "passage");
          }}
          onSubmit={c.submitSearch}
        />
        {mode === "passage" ? (
          <>
            <PreviewCardAlert
              error={error}
              showDegradedWarning={Boolean(
                passageResult?.degraded_reason &&
                  DEGRADED_WARNING_REASONS.has(passageResult.degraded_reason),
              )}
              onRetry={c.retryPassage}
            />
            {passageResult ? (
              <PreviewResultsBody
                result={passageResult}
                detailLevel={level}
                emptyDescription={resolvePassageEmptyDescription(passageResult)}
                onOpenPassage={
                  props.onOpenPassageDocument
                    ? (item) =>
                        props.onOpenPassageDocument?.({
                          documentId: item.document_id,
                          startLine: item.start_line,
                          endLine: item.end_line,
                          passageId: item.passage_id,
                          queryInput: input,
                          submittedQuery: submitted,
                          detailLevel: level,
                        })
                    : undefined
                }
                focusedPassageId={c.activeFocusedPassageId}
              />
            ) : null}
          </>
        ) : (
          <McpConceptCheckSection
            submitted={submitted !== ""}
            isPending={loading && conceptResult === null && error === null}
            isError={error !== null}
            error={error}
            data={conceptResult ?? undefined}
            onRetry={() => c.runSearch(submitted || input, level, "concept")}
          />
        )}
      </div>
    </Card>
  );
}

/** 设置 → MCP →「检索测试」卡（v3.12 W1 局部深色聚焦卡）。 */
export function McpPreviewQueryCard(props: McpPreviewQueryCardProps) {
  return (
    <ConfigProvider
      theme={{ ...buildAppTheme(true), inherit: false, cssVar: { key: "cheeses-mcp-spotlight" } }}
    >
      <McpPreviewQueryCardInner {...props} />
    </ConfigProvider>
  );
}
