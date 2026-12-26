import { ApiClientError } from "@/lib/api-client";
import type {
  ContextLayerDetailLevel,
  McpPassageItem,
  McpPreviewQueryResponse,
} from "@cheeses/shared";
import { Alert, Button, Card, Divider, Empty, Space, Tag, Typography, theme } from "antd";

const DETAIL_LEVEL_LABELS: Record<ContextLayerDetailLevel, string> = {
  l0: "摘要",
  l1: "要点",
  l2: "原文",
};

function PreviewResultItem({
  item,
  detailLevel,
  onOpenPassage,
  focusedPassageId,
}: {
  readonly item: McpPassageItem;
  readonly detailLevel: ContextLayerDetailLevel;
  readonly onOpenPassage?: (item: McpPassageItem) => void;
  readonly focusedPassageId?: string | null;
}) {
  const { token } = theme.useToken();
  const level = item.detail_level ?? detailLevel;
  const lineRange =
    item.start_line === item.end_line
      ? `第 ${item.start_line} 行`
      : `第 ${item.start_line}–${item.end_line} 行`;
  const l1Facts = item.l1_facts ?? [];
  const titleText = item.document_title || item.relative_path;
  const isFocused = focusedPassageId === item.passage_id;

  return (
    <Card
      size="small"
      style={
        isFocused ? { outline: `2px solid ${token.colorPrimary}`, outlineOffset: 1 } : undefined
      }
      data-testid={`mcp-preview-item-${item.passage_id}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Space size="small" wrap>
          {onOpenPassage ? (
            <button
              type="button"
              onClick={() => onOpenPassage(item)}
              data-testid={`mcp-preview-open-${item.passage_id}`}
              className="cursor-pointer border-0 bg-transparent p-0 text-left font-semibold text-inherit hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              {titleText}
            </button>
          ) : (
            <Typography.Text strong>{titleText}</Typography.Text>
          )}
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
        </div>
      ) : (
        <Typography.Paragraph className="mb-0! whitespace-pre-wrap">
          {item.excerpt}
        </Typography.Paragraph>
      )}
    </Card>
  );
}

export function PreviewResultsBody({
  result,
  detailLevel,
  emptyDescription,
  onOpenPassage,
  focusedPassageId,
}: {
  readonly result: McpPreviewQueryResponse;
  readonly detailLevel: ContextLayerDetailLevel;
  readonly emptyDescription: string;
  readonly onOpenPassage?: (item: McpPassageItem) => void;
  readonly focusedPassageId?: string | null;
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
        <PreviewResultItem
          key={item.passage_id}
          item={item}
          detailLevel={detailLevel}
          onOpenPassage={onOpenPassage}
          focusedPassageId={focusedPassageId}
        />
      ))}
    </div>
  );
}

export function PreviewCardAlert({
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
          title={error instanceof ApiClientError ? error.message : "检索测试请求失败，请重试。"}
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
