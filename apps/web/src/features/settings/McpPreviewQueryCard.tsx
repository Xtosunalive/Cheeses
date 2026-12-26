import { apiClient } from "@/lib/api-client";
import { getLibraryGeneration } from "@/lib/api-client-core";
import { v38ApiClient } from "@/lib/api-client-v38";
import { queryKeys } from "@/lib/query-keys";
import type {
  ContextLayerDetailLevel,
  GetAccessPolicyResponse,
  McpPreviewQueryResponse,
  PassageSearchDegradedReason,
} from "@cheeses/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Input, Segmented } from "antd";
import { Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PreviewCardAlert, PreviewResultsBody } from "./McpPreviewResultList";

const DEGRADED_WARNING_REASONS = new Set<PassageSearchDegradedReason>([
  "embedding_endpoint_unreachable",
  "embedding_endpoint_timeout",
  "embedding_endpoint_error",
  "embedding_pii_blocked",
]);

function serializeExposure(data: GetAccessPolicyResponse | undefined): string | null {
  if (!data) return null;
  const pe = data.access_policy?.passage_exposure;
  return `${pe?.enabled ? 1 : 0}:${[...(pe?.allowed_dir_prefixes ?? [])].sort().join("|")}`;
}

/**
 * 设置 → MCP →「助手视角试查」卡（v3.8 W5 / UI-R10-03；v3.11 W1 拆出结果列表子组件）：
 * 调用 `POST /api/mcp/preview-query`，按 L0（精简）/ L1（标准）/ L2（完整）预览
 * 外部助手在当前目录授权下实际可召回的结果、截断标记与向量降级提示。
 */
export function McpPreviewQueryCard() {
  const queryClient = useQueryClient();
  const [queryInput, setQueryInput] = useState("");
  const [detailLevel, setDetailLevel] = useState<ContextLayerDetailLevel>("l1");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<McpPreviewQueryResponse | null>(null);
  const [error, setError] = useState<unknown>(null);

  const abortRef = useRef<AbortController | null>(null);
  const generationRef = useRef<number>(getLibraryGeneration());
  const requestSeqRef = useRef(0);

  const accessPolicyQuery = useQuery({
    queryKey: queryKeys.accessPolicy,
    queryFn: apiClient.getAccessPolicy,
  });
  const exposureFingerprint = useMemo(
    () => serializeExposure(accessPolicyQuery.data),
    [accessPolicyQuery.data],
  );
  const exposureRef = useRef<string | null>(exposureFingerprint);

  const resetPreviewState = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    requestSeqRef.current += 1;
    setSubmittedQuery("");
    setLoading(false);
    setResult(null);
    setError(null);
  }, []);

  // 同页撤权或缩权（passage_exposure 变更）时立即清空旧试查结果，防止屏幕上残留旧内容
  useEffect(() => {
    if (exposureFingerprint === null) return;
    if (exposureRef.current !== null && exposureRef.current !== exposureFingerprint) {
      resetPreviewState();
    }
    exposureRef.current = exposureFingerprint;
  }, [exposureFingerprint, resetPreviewState]);

  // 切库时清空试查结果与晚到响应（libraryGeneration 变化或缓存被移除）
  useEffect(() => {
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      const currentGen = getLibraryGeneration();
      const keyHead = event?.query?.queryKey?.[0];
      if (
        currentGen !== generationRef.current ||
        (keyHead === "libraries" && event.type === "removed")
      ) {
        generationRef.current = currentGen;
        exposureRef.current = serializeExposure(
          queryClient.getQueryData<GetAccessPolicyResponse>(queryKeys.accessPolicy),
        );
        resetPreviewState();
      }
    });
    return () => {
      unsubscribe();
      abortRef.current?.abort();
    };
  }, [queryClient, resetPreviewState]);

  const runPreview = useCallback(async (rawQuery: string, level: ContextLayerDetailLevel) => {
    const trimmed = rawQuery.trim();
    if (!trimmed) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqSeq = ++requestSeqRef.current;
    const reqGen = getLibraryGeneration();

    setSubmittedQuery(trimmed);
    setLoading(true);
    setError(null);

    try {
      const res = await v38ApiClient.previewMcpQuery(
        { query: trimmed, detail_level: level, limit: 10, offset: 0 },
        { signal: controller.signal },
      );
      if (
        controller.signal.aborted ||
        requestSeqRef.current !== reqSeq ||
        getLibraryGeneration() !== reqGen
      ) {
        return;
      }
      setResult(res);
    } catch (err) {
      if (
        controller.signal.aborted ||
        requestSeqRef.current !== reqSeq ||
        getLibraryGeneration() !== reqGen
      ) {
        return;
      }
      setResult(null);
      setError(err);
    } finally {
      if (!controller.signal.aborted && requestSeqRef.current === reqSeq) {
        setLoading(false);
      }
    }
  }, []);

  const handleQueryChange = (value: string) => {
    setQueryInput(value);
    if (value.trim() === "") {
      resetPreviewState();
    }
  };

  const handleLevelChange = (next: ContextLayerDetailLevel) => {
    setDetailLevel(next);
    if (submittedQuery !== "") {
      void runPreview(submittedQuery, next);
    }
  };

  const showDegradedWarning = Boolean(
    result?.degraded_reason && DEGRADED_WARNING_REASONS.has(result.degraded_reason),
  );
  const emptyDescription =
    result && (!result.enabled || result.allowed_dir_prefixes.length === 0)
      ? "当前未开放任何目录，外部助手返回无结果"
      : "当前授权范围内无匹配结果";

  return (
    <Card size="small" title="助手视角试查" data-testid="mcp-preview-query-card">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            allowClear
            value={queryInput}
            onChange={(e) => handleQueryChange(e.target.value)}
            onPressEnter={() => void runPreview(queryInput, detailLevel)}
            prefix={<Search />}
            className="max-w-sm flex-1"
            placeholder="输入外部助手查询词"
            aria-label="助手视角试查查询词"
            data-testid="mcp-preview-query-input"
          />
          <Segmented
            value={detailLevel}
            onChange={(v) => handleLevelChange(v as ContextLayerDetailLevel)}
            options={[
              { label: "精简（仅摘要）", value: "l0" },
              { label: "标准（要点与提醒）", value: "l1" },
              { label: "完整（原文片段）", value: "l2" },
            ]}
            data-testid="mcp-preview-detail-level"
          />
          <Button
            type="primary"
            loading={loading}
            onClick={() => void runPreview(queryInput, detailLevel)}
            data-testid="btn-mcp-preview-search"
          >
            测试搜索
          </Button>
        </div>

        <PreviewCardAlert
          error={error}
          showDegradedWarning={showDegradedWarning}
          onRetry={() => void runPreview(submittedQuery || queryInput, detailLevel)}
        />

        {result ? (
          <PreviewResultsBody
            result={result}
            detailLevel={detailLevel}
            emptyDescription={emptyDescription}
          />
        ) : null}
      </div>
    </Card>
  );
}
