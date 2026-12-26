import { apiClient } from "@/lib/api-client";
import { getLibraryGeneration } from "@/lib/api-client-core";
import { v38ApiClient } from "@/lib/api-client-v38";
import { queryKeys } from "@/lib/query-keys";
import type {
  CheckAnswerableResponse,
  ContextLayerDetailLevel,
  GetAccessPolicyResponse,
  McpPreviewQueryResponse,
  PassageSearchDegradedReason,
} from "@cheeses/shared";
import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Input, Segmented } from "antd";
import { Search } from "lucide-react";
import { type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { McpConceptCheckSection } from "./McpConceptCheckSection";
import { PreviewCardAlert, PreviewResultsBody } from "./McpPreviewResultList";

type TestMode = "passage" | "concept";

const DEGRADED_WARNING_REASONS = new Set<PassageSearchDegradedReason>([
  "embedding_endpoint_unreachable",
  "embedding_endpoint_timeout",
  "embedding_endpoint_error",
  "embedding_pii_blocked",
]);

function serializeExposure(
  data: GetAccessPolicyResponse | undefined,
  dataUpdatedAt: number,
): string | null {
  if (!data) return null;
  const pe = data.access_policy?.passage_exposure;
  const me = data.access_policy?.mcp_exposure;
  const domains = [...(me?.allowed_domain_ids ?? [])].sort().join("|");
  return `${dataUpdatedAt}:${pe?.enabled ? 1 : 0}:${[...(pe?.allowed_dir_prefixes ?? [])].sort().join("|")}::${domains}`;
}

function resolvePassageEmptyDescription(result: McpPreviewQueryResponse | null): string {
  return result && (!result.enabled || result.allowed_dir_prefixes.length === 0)
    ? "当前未开放任何目录，外部助手返回无结果"
    : "当前授权范围内无匹配结果";
}

function McpTestToolbar({
  mode,
  queryInput,
  detailLevel,
  isBusy,
  disabled,
  onQueryChange,
  onLevelChange,
  onSubmit,
}: {
  readonly mode: TestMode;
  readonly queryInput: string;
  readonly detailLevel: ContextLayerDetailLevel;
  readonly isBusy: boolean;
  readonly disabled: boolean;
  readonly onQueryChange: (val: string) => void;
  readonly onLevelChange: (next: ContextLayerDetailLevel) => void;
  readonly onSubmit: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        allowClear
        disabled={disabled}
        value={queryInput}
        onChange={(e) => onQueryChange(e.target.value)}
        onPressEnter={() => {
          if (!disabled) onSubmit();
        }}
        prefix={<Search />}
        className="max-w-sm flex-1"
        placeholder={
          mode === "concept"
            ? "输入问题测试概念命中，例如：Kafka 的顺序写盘是什么？"
            : "输入查询词测试片段召回"
        }
        aria-label="检索测试查询词"
        data-testid="mcp-preview-query-input"
      />
      {mode === "passage" ? (
        <Segmented
          disabled={disabled}
          value={detailLevel}
          onChange={(v) => onLevelChange(v as ContextLayerDetailLevel)}
          options={[
            { label: "精简（仅摘要）", value: "l0" },
            { label: "标准（要点与提醒）", value: "l1" },
            { label: "完整（原文片段）", value: "l2" },
          ]}
          data-testid="mcp-preview-detail-level"
        />
      ) : null}
      <Button
        type="primary"
        loading={isBusy}
        disabled={disabled}
        onClick={onSubmit}
        data-testid="btn-mcp-preview-search"
      >
        测试检索
      </Button>
    </div>
  );
}

function useResetPreviewOnScopeChange(
  queryClient: ReturnType<typeof useQueryClient>,
  exposureFingerprint: string | null,
  isPolicySaving: boolean,
  resetPreviewState: () => void,
  abortRef: MutableRefObject<AbortController | null>,
) {
  const generationRef = useRef<number>(getLibraryGeneration());
  const exposureRef = useRef<string | null>(exposureFingerprint);
  const prevSavingRef = useRef<boolean>(isPolicySaving);

  useEffect(() => {
    if (isPolicySaving || prevSavingRef.current !== isPolicySaving) {
      resetPreviewState();
    }
    prevSavingRef.current = isPolicySaving;
  }, [isPolicySaving, resetPreviewState]);

  useEffect(() => {
    if (exposureFingerprint === null) return;
    if (exposureRef.current !== null && exposureRef.current !== exposureFingerprint) {
      resetPreviewState();
    }
    exposureRef.current = exposureFingerprint;
  }, [exposureFingerprint, resetPreviewState]);

  useEffect(() => {
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      const currentGen = getLibraryGeneration();
      const keyHead = event?.query?.queryKey?.[0];
      if (
        currentGen !== generationRef.current ||
        (keyHead === "libraries" && event.type === "removed")
      ) {
        generationRef.current = currentGen;
        const policyState = queryClient.getQueryState<GetAccessPolicyResponse>(
          queryKeys.accessPolicy,
        );
        exposureRef.current = serializeExposure(policyState?.data, policyState?.dataUpdatedAt ?? 0);
        resetPreviewState();
      }
    });
    return () => {
      unsubscribe();
      abortRef.current?.abort();
    };
  }, [queryClient, resetPreviewState, abortRef]);
}

/**
 * 设置 → MCP →「检索测试」卡（v3.11 W3：退役合并旧 McpCheckCard，统一概念与片段测试）：
 * - 「片段」模式：调用 `POST /api/mcp/preview-query`，按 L0 / L1 / L2 预览目录授权下的片段召回；
 * - 「概念」模式：调用 `POST /api/mcp/check-answerable`，与片段通道共用 AbortController + 序号 + 库代数防竞态。
 */
export function McpPreviewQueryCard() {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<TestMode>("passage");
  const [queryInput, setQueryInput] = useState("");
  const [detailLevel, setDetailLevel] = useState<ContextLayerDetailLevel>("l1");
  const [submittedPassageQuery, setSubmittedPassageQuery] = useState("");
  const [submittedConceptQuery, setSubmittedConceptQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [passageResult, setPassageResult] = useState<McpPreviewQueryResponse | null>(null);
  const [conceptResult, setConceptResult] = useState<CheckAnswerableResponse | null>(null);
  const [error, setError] = useState<unknown>(null);

  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  const isPolicySaving = useIsMutating({ mutationKey: ["mcp-access-policy-mutation"] }) > 0;

  const accessPolicyQuery = useQuery({
    queryKey: queryKeys.accessPolicy,
    queryFn: apiClient.getAccessPolicy,
  });
  const exposureFingerprint = useMemo(
    () => serializeExposure(accessPolicyQuery.data, accessPolicyQuery.dataUpdatedAt),
    [accessPolicyQuery.data, accessPolicyQuery.dataUpdatedAt],
  );

  const resetPreviewState = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    requestSeqRef.current += 1;
    setSubmittedPassageQuery("");
    setSubmittedConceptQuery("");
    setLoading(false);
    setPassageResult(null);
    setConceptResult(null);
    setError(null);
  }, []);

  useResetPreviewOnScopeChange(
    queryClient,
    exposureFingerprint,
    isPolicySaving,
    resetPreviewState,
    abortRef,
  );

  const runGuarded = useCallback(
    async <T,>(
      task: (signal: AbortSignal) => Promise<T>,
      onSuccess: (res: T) => void,
      onErrorClear: () => void,
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const reqSeq = ++requestSeqRef.current;
      const reqGen = getLibraryGeneration();
      const isStale = () =>
        controller.signal.aborted ||
        requestSeqRef.current !== reqSeq ||
        getLibraryGeneration() !== reqGen;
      setLoading(true);
      setError(null);
      try {
        const res = await task(controller.signal);
        if (isStale()) return;
        onSuccess(res);
      } catch (err) {
        if (isStale()) return;
        onErrorClear();
        setError(err);
      } finally {
        if (!controller.signal.aborted && requestSeqRef.current === reqSeq) setLoading(false);
      }
    },
    [],
  );

  const runPassagePreview = useCallback(
    (rawQuery: string, level: ContextLayerDetailLevel) => {
      const trimmed = rawQuery.trim();
      if (!trimmed) return;
      setSubmittedPassageQuery(trimmed);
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

  const runConceptCheck = useCallback(
    (rawQuery: string) => {
      const trimmed = rawQuery.trim();
      if (!trimmed) return;
      setSubmittedConceptQuery(trimmed);
      void runGuarded(
        (signal) => apiClient.checkAnswerable({ question: trimmed }, { signal }),
        setConceptResult,
        () => setConceptResult(null),
      );
    },
    [runGuarded],
  );

  const handleSubmit = () => {
    if (isPolicySaving) return;
    if (mode === "concept") void runConceptCheck(queryInput);
    else void runPassagePreview(queryInput, detailLevel);
  };

  const handleQueryChange = (value: string) => {
    setQueryInput(value);
    if (value.trim() === "") resetPreviewState();
  };

  const handleLevelChange = (next: ContextLayerDetailLevel) => {
    setDetailLevel(next);
    if (mode === "passage" && submittedPassageQuery !== "") {
      void runPassagePreview(submittedPassageQuery, next);
    }
  };

  const showDegradedWarning = Boolean(
    passageResult?.degraded_reason && DEGRADED_WARNING_REASONS.has(passageResult.degraded_reason),
  );
  const emptyDescription = resolvePassageEmptyDescription(passageResult);

  return (
    <Card
      size="small"
      title="检索测试"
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
          onQueryChange={handleQueryChange}
          onLevelChange={handleLevelChange}
          onSubmit={handleSubmit}
        />

        {mode === "passage" ? (
          <>
            <PreviewCardAlert
              error={error}
              showDegradedWarning={showDegradedWarning}
              onRetry={() =>
                void runPassagePreview(submittedPassageQuery || queryInput, detailLevel)
              }
            />
            {passageResult ? (
              <PreviewResultsBody
                result={passageResult}
                detailLevel={detailLevel}
                emptyDescription={emptyDescription}
              />
            ) : null}
          </>
        ) : (
          <McpConceptCheckSection
            submitted={submittedConceptQuery !== ""}
            isPending={loading && conceptResult === null && error === null}
            isError={error !== null}
            error={error}
            data={conceptResult ?? undefined}
            onRetry={() => void runConceptCheck(submittedConceptQuery || queryInput)}
          />
        )}
      </div>
    </Card>
  );
}
