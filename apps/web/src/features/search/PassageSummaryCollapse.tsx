import { getExpectedLibraryId, getLibraryGeneration } from "@/lib/api-client-core";
import { formatSummaryErrorMessage, v38ApiClient } from "@/lib/api-client-v38";
import type {
  ContextLayerCitation,
  ContextLayerStatus,
  ContextLayerSummary,
} from "@cheeses/shared";
import { Alert, Button, Collapse, Space, Spin, Tooltip, Typography, theme } from "antd";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  PASSAGE_SUMMARY_PLAIN_META,
  type PassageSummaryDotState,
  getPassageSummaryDot,
  setPassageSummaryDot,
  subscribePassageSummaryDot,
} from "./search-workbench-helpers";

const { Text } = Typography;
type DotState = PassageSummaryDotState;
type OpenDocFn = (documentId: string, lineNo?: number) => void;

export interface PassageSummaryCollapseProps {
  passageId: string;
  onOpenDocument: OpenDocFn;
}

const collapseStyles = {
  header: { paddingInline: 0 },
  body: { paddingInline: 0, paddingBottom: 4 },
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
  regenerating,
  onRegenerate,
  onOpenDocument,
}: {
  passageId: string;
  data: ContextLayerSummary;
  regenerating: boolean;
  onRegenerate: () => void;
  onOpenDocument: OpenDocFn;
}) {
  return (
    <div className="space-y-2" data-testid={`passage-summary-ready-${passageId}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          {data.l0 ? (
            <div>
              <Text strong>一句话摘要：</Text>
              <Text>{data.l0}</Text>
            </div>
          ) : null}
        </div>
        <Tooltip title="重新生成" trigger={["hover", "focus"]}>
          <Button
            size="small"
            type="text"
            aria-label="重新生成"
            icon={<RefreshCw />}
            loading={regenerating}
            onClick={onRegenerate}
            data-testid={`passage-summary-regenerate-${passageId}`}
          />
        </Tooltip>
      </div>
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

function SummaryBodyContent({
  passageId,
  data,
  loading,
  errorMessage,
  onRegenerate,
  onOpenDocument,
}: {
  passageId: string;
  data: ContextLayerSummary | null;
  loading: boolean;
  errorMessage: string | null;
  onRegenerate: () => void;
  onOpenDocument: OpenDocFn;
}) {
  if ((loading && data?.status !== "ready") || (!errorMessage && data?.status === "generating")) {
    return (
      <Space size="small" data-testid={`passage-summary-generating-${passageId}`}>
        <Spin size="small" />
        <Text type="secondary">正在生成摘要，不影响查看原文</Text>
      </Space>
    );
  }
  const retryAlert = errorMessage
    ? {
        title: errorMessage,
        alertTestId: `passage-summary-error-${passageId}`,
        btnTestId: `passage-summary-retry-query-${passageId}`,
      }
    : data?.status === "failed"
      ? {
          title: formatSummaryErrorMessage(data.error_message),
          alertTestId: `passage-summary-failed-${passageId}`,
          btnTestId: `passage-summary-retry-failed-${passageId}`,
        }
      : null;
  if (retryAlert) {
    return (
      <Alert
        type="warning"
        showIcon
        title={retryAlert.title}
        data-testid={retryAlert.alertTestId}
        action={
          errorMessage || data?.retryable === true ? (
            <Button
              size="small"
              loading={loading}
              onClick={onRegenerate}
              data-testid={retryAlert.btnTestId}
            >
              重试
            </Button>
          ) : undefined
        }
      />
    );
  }
  if (!data) return null;
  if (data.status === "ready") {
    return (
      <ReadySummaryContent
        passageId={passageId}
        data={data}
        regenerating={loading}
        onRegenerate={onRegenerate}
        onOpenDocument={onOpenDocument}
      />
    );
  }
  const plainMeta = PASSAGE_SUMMARY_PLAIN_META[data.status];
  return plainMeta ? (
    <Text type="secondary" data-testid={`passage-summary-${plainMeta.suffix}-${passageId}`}>
      {plainMeta.text}
    </Text>
  ) : null;
}

/** v3.10 W3（1A 按需生成）：搜索原段折叠「AI 摘要」区，点开按需生成，切段/切库丢弃迟到响应。 */
export function PassageSummaryCollapse({ passageId, onOpenDocument }: PassageSummaryCollapseProps) {
  const { token } = theme.useToken();
  const [expanded, setExpanded] = useState(false);
  const [hasExpanded, setHasExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<ContextLayerSummary | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const libraryGeneration = getLibraryGeneration();
  const libraryId = getExpectedLibraryId();
  const targetKey = `${libraryGeneration}:${libraryId ?? ""}:${passageId}`;

  const dotState = useSyncExternalStore(
    subscribePassageSummaryDot,
    () => getPassageSummaryDot(targetKey),
    () => null,
  );

  const requestSeqRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const activeKeyRef = useRef(targetKey);
  const settledDotRef = useRef<DotState>(null);
  activeKeyRef.current = targetKey;

  const abortInFlight = useCallback((restoreKey?: string) => {
    const hadInFlight = controllerRef.current !== null;
    controllerRef.current?.abort();
    controllerRef.current = null;
    requestSeqRef.current += 1;
    if (hadInFlight && restoreKey && getPassageSummaryDot(restoreKey) === "generating") {
      setPassageSummaryDot(restoreKey, settledDotRef.current);
    }
  }, []);

  useEffect(() => {
    const keyForEffect = targetKey;
    abortInFlight();
    setExpanded(false);
    setHasExpanded(false);
    setLoading(false);
    setData(null);
    setErrorMessage(null);
    return () => {
      abortInFlight(keyForEffect);
    };
  }, [targetKey, abortInFlight]);

  const runGenerate = useCallback(
    (force: boolean) => {
      const currentDot = getPassageSummaryDot(targetKey);
      if (currentDot !== "generating") {
        settledDotRef.current = currentDot;
      }
      abortInFlight();
      const seq = requestSeqRef.current;
      const controller = new AbortController();
      controllerRef.current = controller;
      const expectedKey = targetKey;
      const expectedLibGen = libraryGeneration;
      const expectedLibId = libraryId;

      setLoading(true);
      setErrorMessage(null);
      setPassageSummaryDot(expectedKey, "generating");

      void v38ApiClient
        .generatePassageSummary(
          passageId,
          { detail_level: "l1", force },
          { signal: controller.signal },
        )
        .then((res) => {
          if (controller.signal.aborted) return;
          if (requestSeqRef.current !== seq) return;
          if (activeKeyRef.current !== expectedKey) return;
          if (
            getLibraryGeneration() !== expectedLibGen ||
            getExpectedLibraryId() !== expectedLibId
          ) {
            return;
          }
          controllerRef.current = null;
          setData(res);
          setErrorMessage(null);
          setPassageSummaryDot(expectedKey, res.status);
          setLoading(false);
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          if (err instanceof DOMException && err.name === "AbortError") return;
          if (requestSeqRef.current !== seq) return;
          if (activeKeyRef.current !== expectedKey) return;
          if (
            getLibraryGeneration() !== expectedLibGen ||
            getExpectedLibraryId() !== expectedLibId
          ) {
            return;
          }
          controllerRef.current = null;
          setErrorMessage(
            formatSummaryErrorMessage(err instanceof Error ? err.message : undefined),
          );
          setPassageSummaryDot(expectedKey, "error");
          setLoading(false);
        });
    },
    [passageId, targetKey, libraryGeneration, libraryId, abortInFlight],
  );

  const handleChange = (keys: string | string[]) => {
    const next = Array.isArray(keys) ? keys.length > 0 : Boolean(keys);
    setExpanded(next);
    if (next) {
      setHasExpanded(true);
      // 收起后再展开时先隐藏未校验旧数据，交由服务端按当前模型/原文哈希/排除策略重新核验
      setData(null);
      setErrorMessage(null);
      runGenerate(false);
    } else {
      abortInFlight(targetKey);
      setLoading(false);
    }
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
              <SummaryBodyContent
                passageId={passageId}
                data={data}
                loading={loading}
                errorMessage={errorMessage}
                onRegenerate={() => runGenerate(true)}
                onOpenDocument={onOpenDocument}
              />
            ) : null,
          },
        ]}
      />
    </div>
  );
}
