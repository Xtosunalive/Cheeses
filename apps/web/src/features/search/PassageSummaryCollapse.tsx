import {
  formatSummaryErrorMessage,
  formatSummaryQueueRejectReason,
  v38ApiClient,
} from "@/lib/api-client-v38";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type {
  ContextLayerCitation,
  ContextLayerStatus,
  ContextLayerSummary,
} from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Collapse, Space, Spin, Typography, theme } from "antd";
import { useEffect, useState } from "react";

const { Text } = Typography;
type DotState = ContextLayerStatus | "error" | null;
type OpenDocFn = (documentId: string, lineNo?: number) => void;

export interface PassageSummaryCollapseProps {
  passageId: string;
  onOpenDocument: OpenDocFn;
}

const collapseStyles = {
  header: { paddingInline: 0 },
  body: { paddingInline: 0, paddingBottom: 4 },
};

const PLAIN_STATUS_META: Partial<Record<ContextLayerStatus, { suffix: string; text: string }>> = {
  not_generated: { suffix: "not-generated", text: "尚未生成摘要" },
  no_match: { suffix: "no-match", text: "暂无匹配摘要" },
  unauthorized: { suffix: "unauthorized", text: "未开启自动摘要或无权限查看" },
};

function resolveDotColor(dotState: DotState, token: ReturnType<typeof theme.useToken>["token"]) {
  if (dotState === "ready") return token.colorSuccess;
  if (dotState === "failed" || dotState === "error") return token.colorError;
  if (dotState === "generating" || dotState === "not_generated") return token.colorWarning;
  if (dotState === "no_match" || dotState === "unauthorized") return token.colorTextSecondary;
  return token.colorTextTertiary;
}

const DOT_CLS = "inline-block h-1.5 w-1.5 shrink-0 rounded-full";

function CitationLinks({
  citations,
  onOpenDocument,
  testIdPrefix,
}: {
  citations: readonly ContextLayerCitation[];
  onOpenDocument: OpenDocFn;
  testIdPrefix: string;
}) {
  const { token } = theme.useToken();
  return (
    <div className="flex flex-wrap items-center gap-2">
      {citations.map((c, idx) => (
        <button
          key={`${c.document_id}-${c.start_line}-${c.end_line}-${idx}`}
          type="button"
          onClick={() => onOpenDocument(c.document_id, c.start_line)}
          className="micro cursor-pointer border-0 bg-transparent p-0 tabular-nums hover:underline"
          style={{ color: token.colorLink }}
          data-testid={`${testIdPrefix}-${idx}`}
        >
          {c.end_line > c.start_line ? `L${c.start_line}–L${c.end_line}` : `L${c.start_line}`}
        </button>
      ))}
    </div>
  );
}

function ReadySummaryContent({
  passageId,
  data,
  onOpenDocument,
}: { passageId: string; data: ContextLayerSummary; onOpenDocument: OpenDocFn }) {
  const { token } = theme.useToken();
  return (
    <div className="space-y-2" data-testid={`passage-summary-ready-${passageId}`}>
      {data.l0 ? (
        <div>
          <Text strong>一句话摘要：</Text>
          <Text>{data.l0}</Text>
        </div>
      ) : null}
      {data.l1_facts.length > 0 ? (
        <div className="space-y-1">
          <Text strong>要点：</Text>
          <ul className="m-0 list-disc space-y-0.5 pl-4">
            {data.l1_facts.map((fact, idx) => (
              <li key={`${idx}-${fact}`}>
                <Text type="secondary">{fact}</Text>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {data.l1_gaps.length > 0 ? (
        <div className="space-y-1.5">
          {data.l1_gaps.map((gap, idx) => (
            <div
              key={`${gap.kind}-${idx}-${gap.summary}`}
              className="flex items-start gap-2 rounded-[6px] px-2.5 py-1.5"
              style={{
                border: `1px solid ${token.colorBorderSecondary}`,
                backgroundColor: token.colorBgLayout,
              }}
              data-testid={`passage-summary-gap-${passageId}-${idx}`}
            >
              <span
                aria-hidden="true"
                className={`${DOT_CLS} mt-1.5`}
                style={{ backgroundColor: token.colorWarning }}
              />
              <div className="min-w-0 flex-1 space-y-1">
                <Text type="secondary">{gap.summary}</Text>
                {gap.citations.length > 0 ? (
                  <CitationLinks
                    citations={gap.citations}
                    onOpenDocument={onOpenDocument}
                    testIdPrefix={`passage-summary-gap-cite-${passageId}-${idx}`}
                  />
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ) : null}
      {data.citations.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <Text type="secondary" className="micro">
            出处：
          </Text>
          <CitationLinks
            citations={data.citations}
            onOpenDocument={onOpenDocument}
            testIdPrefix={`passage-summary-cite-${passageId}`}
          />
        </div>
      ) : null}
    </div>
  );
}

function SummaryStatusContent({
  passageId,
  expanded,
  onOpenDocument,
  onDotStateChange,
}: {
  passageId: string;
  expanded: boolean;
  onOpenDocument: OpenDocFn;
  onDotStateChange: (next: DotState) => void;
}) {
  const [retrying, setRetrying] = useState(false);
  const summaryQuery = useQuery({
    queryKey: queryKeys.passageSummary(passageId, "l1"),
    queryFn: () => v38ApiClient.getPassageSummary(passageId, "l1"),
    enabled: expanded,
  });

  useEffect(() => {
    if (summaryQuery.isError) onDotStateChange("error");
    else if (summaryQuery.data) onDotStateChange(summaryQuery.data.status);
  }, [summaryQuery.isError, summaryQuery.data, onDotStateChange]);

  const handleRetryFailed = async (documentId: string | null) => {
    setRetrying(true);
    try {
      const res = await v38ApiClient.retrySummaryQueue({
        document_ids: documentId ? [documentId] : undefined,
        force_retry_failed: true,
      });
      if (!res.accepted) {
        toast.info(formatSummaryQueueRejectReason(res.reason));
      } else {
        await summaryQuery.refetch();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "重试摘要生成失败");
    } finally {
      setRetrying(false);
    }
  };

  const renderSpinner = (text: string, testId: string) => (
    <Space size="small" data-testid={testId}>
      <Spin size="small" />
      <Text type="secondary">{text}</Text>
    </Space>
  );
  const renderRetryAlert = (
    title: string,
    testId: string,
    btnTestId: string,
    onRetry: () => void,
    btnLoading = false,
  ) => (
    <Alert
      type="warning"
      showIcon
      title={title}
      data-testid={testId}
      action={
        <Button size="small" loading={btnLoading} onClick={onRetry} data-testid={btnTestId}>
          重试
        </Button>
      }
    />
  );

  if (summaryQuery.isLoading || (summaryQuery.isPending && expanded)) {
    return renderSpinner("正在加载摘要，不影响查看原文", `passage-summary-loading-${passageId}`);
  }
  if (summaryQuery.isError) {
    return renderRetryAlert(
      "加载摘要失败",
      `passage-summary-error-${passageId}`,
      `passage-summary-retry-query-${passageId}`,
      () => void summaryQuery.refetch(),
    );
  }
  const data = summaryQuery.data;
  if (!data) return null;
  if (data.status === "ready") {
    return (
      <ReadySummaryContent passageId={passageId} data={data} onOpenDocument={onOpenDocument} />
    );
  }
  if (data.status === "generating") {
    return renderSpinner("正在生成摘要，不影响查看原文", `passage-summary-generating-${passageId}`);
  }
  if (data.status === "failed") {
    return renderRetryAlert(
      formatSummaryErrorMessage(data.error_message),
      `passage-summary-failed-${passageId}`,
      `passage-summary-retry-failed-${passageId}`,
      () => void handleRetryFailed(data.document_id),
      retrying,
    );
  }
  const plainMeta = PLAIN_STATUS_META[data.status];
  return plainMeta ? (
    <Text type="secondary" data-testid={`passage-summary-${plainMeta.suffix}-${passageId}`}>
      {plainMeta.text}
    </Text>
  ) : null;
}

/** v3.8 W5（UI-R25-01 / UI-R25-02）：原段 L0/L1 轻折叠摘要区。 */
export function PassageSummaryCollapse({ passageId, onOpenDocument }: PassageSummaryCollapseProps) {
  const { token } = theme.useToken();
  const [expanded, setExpanded] = useState(false);
  const [hasExpanded, setHasExpanded] = useState(false);
  const [dotState, setDotState] = useState<DotState>(null);

  const handleChange = (keys: string | string[]) => {
    const next = Array.isArray(keys) ? keys.length > 0 : Boolean(keys);
    setExpanded(next);
    if (next) setHasExpanded(true);
  };

  return (
    <div
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      data-testid={`passage-summary-collapse-${passageId}`}
    >
      <Collapse
        ghost
        size="small"
        styles={collapseStyles}
        activeKey={expanded ? ["summary"] : []}
        onChange={handleChange}
        items={[
          {
            key: "summary",
            label: (
              <Space size="small" data-testid={`passage-summary-trigger-${passageId}`}>
                <span
                  aria-hidden="true"
                  data-testid={`passage-summary-dot-${passageId}`}
                  className={DOT_CLS}
                  style={{ backgroundColor: resolveDotColor(dotState, token) }}
                />
                <Text type="secondary">AI 摘要</Text>
              </Space>
            ),
            children: hasExpanded ? (
              <SummaryStatusContent
                passageId={passageId}
                expanded={expanded}
                onOpenDocument={onOpenDocument}
                onDotStateChange={setDotState}
              />
            ) : null,
          },
        ]}
      />
    </div>
  );
}
