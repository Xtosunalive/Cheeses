import { ApiClientError } from "@/lib/api-client";
import type { McpMemoryEvidenceCard, McpSearchMemoryOutput } from "@cheeses/shared";
import { Alert, Button, Card, Empty, Typography, theme } from "antd";
import { FileText } from "lucide-react";
import { DEGRADED_WARNING_REASONS } from "./mcp-preview-helpers";

export interface McpMemoryResultListProps {
  readonly result: McpSearchMemoryOutput | null;
  readonly error: unknown;
  readonly onRetry: () => void;
  readonly onOpenDocument?: (card: McpMemoryEvidenceCard) => void;
  readonly focusedCardKey?: string | null;
}

export function buildMemoryCardKey(
  card: Pick<McpMemoryEvidenceCard, "recall_route" | "document_id" | "start_line" | "end_line">,
): string {
  return `${card.recall_route}:${card.document_id}:${card.start_line}-${card.end_line}`;
}

const ROUTE_LABEL: Record<McpMemoryEvidenceCard["recall_route"], string> = {
  concept: "概念证据",
  passage: "原文片段",
};

function formatLineLocator(card: McpMemoryEvidenceCard): string {
  if (card.resolved_locator) return card.resolved_locator;
  if (card.locator) return card.locator;
  return card.start_line === card.end_line
    ? `第 ${card.start_line} 行`
    : `第 ${card.start_line}–${card.end_line} 行`;
}

function MemoryEvidenceCardItem({
  card,
  cardKey,
  focused,
  onOpenDocument,
}: {
  readonly card: McpMemoryEvidenceCard;
  readonly cardKey: string;
  readonly focused: boolean;
  readonly onOpenDocument?: (card: McpMemoryEvidenceCard) => void;
}) {
  const { token } = theme.useToken();
  const locatorLabel = formatLineLocator(card);
  const routeLabel = ROUTE_LABEL[card.recall_route];

  return (
    <Card
      size="small"
      style={{
        background: token.colorBgContainer,
        borderColor: focused ? token.colorPrimary : token.colorBorderSecondary,
      }}
      data-testid={`mcp-memory-item-${card.document_id}-${card.start_line}`}
      data-focused={focused ? "true" : undefined}
    >
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <FileText
              aria-hidden="true"
              className="size-3.5 shrink-0"
              style={{ color: token.colorTextTertiary }}
            />
            {onOpenDocument ? (
              <button
                type="button"
                onClick={() => onOpenDocument(card)}
                className="cursor-pointer truncate border-0 bg-transparent p-0 text-left font-medium text-inherit hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
                data-testid={`mcp-memory-open-${card.document_id}-${card.start_line}`}
                data-memory-open-key={cardKey}
              >
                {card.relative_path}
              </button>
            ) : (
              <Typography.Text strong className="truncate">
                {card.relative_path}
              </Typography.Text>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span
              className="micro rounded px-1.5 py-0.5"
              style={{
                background: token.colorFillQuaternary,
                border: `1px solid ${token.colorBorderSecondary}`,
                color: token.colorTextSecondary,
              }}
              data-testid="mcp-memory-route-label"
            >
              {routeLabel}
            </span>
            <Typography.Text type="secondary" className="micro tabular-nums">
              {locatorLabel}
            </Typography.Text>
          </div>
        </div>

        {card.concept_name ? (
          <Typography.Text type="secondary" className="micro block">
            关联概念：{card.concept_name}
          </Typography.Text>
        ) : null}

        <Typography.Paragraph className="micro mb-0! whitespace-pre-wrap">
          {card.excerpt}
        </Typography.Paragraph>
      </div>
    </Card>
  );
}

/**
 * MCP「全部」综合记忆试查结果列表（v3.16）：
 * 展示概念证据与目录原段证据卡，点击路径可跳转至对应文档行号。
 */
export function McpMemoryResultList({
  result,
  error,
  onRetry,
  onOpenDocument,
  focusedCardKey,
}: McpMemoryResultListProps) {
  return (
    <div className="space-y-2" data-testid="mcp-memory-result-list">
      {error ? (
        <Alert
          type="error"
          showIcon
          title={error instanceof ApiClientError ? error.message : "检索测试请求失败，请重试。"}
          action={
            <Button size="small" onClick={onRetry} data-testid="btn-mcp-memory-retry">
              重试
            </Button>
          }
          data-testid="mcp-memory-error-alert"
        />
      ) : null}

      {result &&
      result.retrieval_status === "degraded" &&
      result.degraded_reason !== null &&
      DEGRADED_WARNING_REASONS.has(result.degraded_reason) ? (
        <Alert
          type="warning"
          showIcon
          title="语义搜索暂时不可用，当前仅按关键词匹配。"
          data-testid="mcp-memory-degraded-alert"
        />
      ) : null}

      {result ? (
        result.items.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="当前授权范围内无匹配结果"
            data-testid="mcp-memory-empty"
          />
        ) : (
          <div className="space-y-2">
            {result.truncated ? (
              <Typography.Text
                type="secondary"
                className="micro block tabular-nums"
                data-testid="mcp-memory-truncated-summary"
              >
                结果已截断，当前展示 {result.items.length} / {result.total}
              </Typography.Text>
            ) : null}
            {result.items.map((card) => {
              const cardKey = buildMemoryCardKey(card);
              return (
                <MemoryEvidenceCardItem
                  key={`${cardKey}:${card.concept_id ?? ""}:${card.locator}`}
                  card={card}
                  cardKey={cardKey}
                  focused={focusedCardKey === cardKey}
                  onOpenDocument={onOpenDocument}
                />
              );
            })}
          </div>
        )
      ) : null}
    </div>
  );
}
