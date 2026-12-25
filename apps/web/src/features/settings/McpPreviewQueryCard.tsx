import { ApiClientError, apiClient } from "@/lib/api-client";
import { getLibraryGeneration } from "@/lib/api-client-core";
import { v38ApiClient } from "@/lib/api-client-v38";
import { queryKeys } from "@/lib/query-keys";
import type {
  ContextLayerDetailLevel,
  GetAccessPolicyResponse,
  McpPassageItem,
  McpPreviewQueryResponse,
  PassageSearchDegradedReason,
} from "@cheeses/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Divider,
  Empty,
  Input,
  Segmented,
  Space,
  Tag,
  Typography,
  theme,
} from "antd";
import { Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const DETAIL_LEVEL_LABELS: Record<ContextLayerDetailLevel, string> = {
  l0: "精简",
  l1: "标准",
  l2: "完整",
};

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

function PreviewResultItem({
  item,
  detailLevel,
}: {
  readonly item: McpPassageItem;
  readonly detailLevel: ContextLayerDetailLevel;
}) {
  const { token } = theme.useToken();
  const level = item.detail_level ?? detailLevel;
  const lineRange = `L${item.start_line}–L${item.end_line}`;
  const l1Facts = item.l1_facts ?? [];
  const l1Gaps = item.l1_gaps ?? [];

  return (
    <Card size="small" data-testid={`mcp-preview-item-${item.passage_id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Space size="small" wrap>
          <Typography.Text strong>{item.document_title || item.relative_path}</Typography.Text>
          <Typography.Text type="secondary" className="tabular-nums">
            {lineRange}
          </Typography.Text>
        </Space>
        <Space size="small" wrap>
          <Tag>{DETAIL_LEVEL_LABELS[level]}</Tag>
          {item.truncated ? <Tag>内容较长已自动截断</Tag> : null}
        </Space>
      </div>

      <Divider className="my-2" />

      {level === "l0" ? (
        <Typography.Paragraph className="mb-0!">{item.l0 || item.excerpt}</Typography.Paragraph>
      ) : level === "l1" ? (
        <div className="space-y-1.5">
          {item.l0 ? (
            <Typography.Paragraph className="mb-0!">{item.l0}</Typography.Paragraph>
          ) : null}
          {l1Facts.length > 0 ? (
            <ul className="m-0 list-disc space-y-0.5 pl-4">
              {l1Facts.map((fact) => (
                <li key={`${item.passage_id}-fact-${fact}`}>
                  <Typography.Text>{fact}</Typography.Text>
                </li>
              ))}
            </ul>
          ) : null}
          {!item.l0 && l1Facts.length === 0 ? (
            <Typography.Paragraph className="mb-0!">{item.excerpt}</Typography.Paragraph>
          ) : null}
          {l1Gaps.length > 0 ? (
            <div className="space-y-1 pt-1" data-testid={`mcp-preview-gaps-${item.passage_id}`}>
              {l1Gaps.map((gap, idx) => (
                <div key={`${gap.kind}-${idx}`} className="flex items-start gap-1.5">
                  <span
                    aria-hidden="true"
                    className="mt-1.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: token.colorWarning }}
                  />
                  <Typography.Text type="secondary" className="micro">
                    {gap.summary}
                  </Typography.Text>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : (
        <Typography.Paragraph className="mb-0! whitespace-pre-wrap">
          {item.excerpt}
        </Typography.Paragraph>
      )}
    </Card>
  );
}

function PreviewResultsBody({
  result,
  detailLevel,
  emptyDescription,
}: {
  readonly result: McpPreviewQueryResponse;
  readonly detailLevel: ContextLayerDetailLevel;
  readonly emptyDescription: string;
}) {
  if (!result.enabled || result.items.length === 0) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={emptyDescription}
        data-testid="mcp-preview-empty"
      />
    );
  }
  return (
    <div className="space-y-2">
      {result.truncated ? (
        <div className="flex items-center gap-2" data-testid="mcp-preview-truncated-summary">
          <Tag>结果已截断</Tag>
          <Typography.Text type="secondary" className="micro tabular-nums">
            当前展示 {result.items.length} / {result.total}
          </Typography.Text>
        </div>
      ) : null}
      {result.items.map((item) => (
        <PreviewResultItem key={item.passage_id} item={item} detailLevel={detailLevel} />
      ))}
    </div>
  );
}

function PreviewCardAlert({
  error,
  showDegradedWarning,
  onRetry,
}: {
  readonly error: unknown;
  readonly showDegradedWarning: boolean;
  readonly onRetry: () => void;
}) {
  return (
    <>
      {error ? (
        <Alert
          type="error"
          showIcon
          title={error instanceof ApiClientError ? error.message : "试查请求失败，请重试。"}
          action={
            <Button size="small" onClick={onRetry} data-testid="btn-mcp-preview-retry">
              重试
            </Button>
          }
          data-testid="mcp-preview-error"
        />
      ) : null}
      {showDegradedWarning ? (
        <Alert
          type="warning"
          showIcon
          title="语义搜索暂时不可用，当前仅按关键词匹配"
          data-testid="mcp-preview-degraded-alert"
        />
      ) : null}
    </>
  );
}

/**
 * 设置 → MCP →「助手视角试查」卡（v3.8 W5 / UI-R10-03）：
 * 调用 `POST /api/mcp/preview-query`，按 L0（精简）/ L1（标准）/ L2（完整）预览
 * 外部助手在当前目录授权下实际可召回的结果、截断标记、L1 缺口提醒与向量降级提示。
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
