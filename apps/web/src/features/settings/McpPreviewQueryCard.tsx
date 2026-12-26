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
import { useCallback, useState } from "react";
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
}

function McpPreviewQueryCardInner({
  onOpenPassageDocument,
  focusedPassageId,
}: McpPreviewQueryCardProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<TestMode>("passage");
  const [queryInput, setQueryInput] = useState("");
  const [detailLevel, setDetailLevel] = useState<ContextLayerDetailLevel>("l1");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [passageResult, setPassageResult] = useState<McpPreviewQueryResponse | null>(null);
  const [conceptResult, setConceptResult] = useState<CheckAnswerableResponse | null>(null);
  const [error, setError] = useState<unknown>(null);
  const isPolicySaving = useIsMutating({ mutationKey: ["mcp-access-policy-mutation"] }) > 0;

  const policyQ = useQuery({
    queryKey: queryKeys.accessPolicy,
    queryFn: apiClient.getAccessPolicy,
  });
  const settingsQ = useQuery({
    queryKey: queryKeys.settings,
    queryFn: async () => (await apiClient.getSettings?.()) ?? null,
  });
  const exposureFingerprint = serializeExposure(policyQ.data, policyQ.dataUpdatedAt);
  const ignorePathsFingerprint = serializeIgnorePaths(settingsQ.data);
  const { abortRef, cancelPending, runGuarded } = useGuardedRunner(setLoading, setError);
  const resetPreviewState = useCallback(() => {
    cancelPending();
    setSubmittedQuery("");
    setLoading(false);
    setPassageResult(null);
    setConceptResult(null);
    setError(null);
  }, [cancelPending]);
  useResetPreviewOnScopeChange(
    queryClient,
    exposureFingerprint,
    ignorePathsFingerprint,
    isPolicySaving,
    resetPreviewState,
    abortRef,
  );

  const runSearch = useCallback(
    (rawQuery: string, level: ContextLayerDetailLevel, targetMode: TestMode) => {
      const trimmed = rawQuery.trim();
      if (!trimmed) return;
      setSubmittedQuery(trimmed);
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
        () => setPassageResult(null),
      );
    },
    [runGuarded],
  );

  const showDegradedWarning = Boolean(
    passageResult?.degraded_reason && DEGRADED_WARNING_REASONS.has(passageResult.degraded_reason),
  );

  return (
    <Card
      size="small"
      title="检索测试"
      style={{ backgroundColor: token.colorBgElevated, borderColor: token.colorBorderSecondary }}
      extra={
        <Segmented<TestMode>
          size="small"
          value={mode}
          onChange={(nextMode) => {
            setMode(nextMode);
            resetPreviewState();
          }}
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
          queryInput={queryInput}
          detailLevel={detailLevel}
          isBusy={loading}
          disabled={isPolicySaving}
          onQueryChange={(value) => {
            setQueryInput(value);
            if (value.trim() === "") resetPreviewState();
          }}
          onLevelChange={(next) => {
            setDetailLevel(next);
            if (mode === "passage" && submittedQuery !== "") {
              runSearch(submittedQuery, next, "passage");
            }
          }}
          onSubmit={() => {
            if (!isPolicySaving) runSearch(queryInput, detailLevel, mode);
          }}
        />
        {mode === "passage" ? (
          <>
            <PreviewCardAlert
              error={error}
              showDegradedWarning={showDegradedWarning}
              onRetry={() => runSearch(submittedQuery || queryInput, detailLevel, "passage")}
            />
            {passageResult ? (
              <PreviewResultsBody
                result={passageResult}
                detailLevel={detailLevel}
                emptyDescription={resolvePassageEmptyDescription(passageResult)}
                onOpenPassage={
                  onOpenPassageDocument
                    ? (item) =>
                        onOpenPassageDocument({
                          documentId: item.document_id,
                          startLine: item.start_line,
                          endLine: item.end_line,
                          passageId: item.passage_id,
                          queryInput,
                          submittedQuery,
                          detailLevel,
                        })
                    : undefined
                }
                focusedPassageId={focusedPassageId}
              />
            ) : null}
          </>
        ) : (
          <McpConceptCheckSection
            submitted={submittedQuery !== ""}
            isPending={loading && conceptResult === null && error === null}
            isError={error !== null}
            error={error}
            data={conceptResult ?? undefined}
            onRetry={() => runSearch(submittedQuery || queryInput, detailLevel, "concept")}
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
      theme={{
        ...buildAppTheme(true),
        inherit: false,
        cssVar: { key: "cheeses-mcp-spotlight" },
      }}
    >
      <McpPreviewQueryCardInner {...props} />
    </ConfigProvider>
  );
}
