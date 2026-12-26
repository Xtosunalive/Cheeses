import { QueryErrorState } from "@/components/shell/QueryErrorState";
import type { CheckAnswerableResponse, CheckAnswerableStatus } from "@cheeses/shared";
import { List, Space, Spin, Tag, Typography, theme } from "antd";

const CHECK_STATUS_LABEL: Record<CheckAnswerableStatus, string> = {
  covered: "命中",
  partial: "部分命中",
  uncovered: "未命中",
};

export interface McpConceptCheckSectionProps {
  readonly submitted: boolean;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly error: unknown;
  readonly data?: CheckAnswerableResponse;
  readonly onRetry: () => void;
}

/**
 * 统一「检索测试」卡的概念模式结果展示区（v3.11 W3：退役旧 McpCheckCard，清彩底标签白名单）：
 * 使用语义状态圆点 + 中性文字展示命中 / 部分命中 / 未命中，严禁使用彩底标签。
 */
export function McpConceptCheckSection({
  submitted,
  isPending,
  isError,
  error,
  data,
  onRetry,
}: McpConceptCheckSectionProps) {
  const { token } = theme.useToken();

  if (!submitted) {
    return null;
  }
  if (isPending) {
    return (
      <div className="flex justify-center py-4" data-testid="mcp-check-loading">
        <Spin />
      </div>
    );
  }
  if (isError || !data) {
    return <QueryErrorState error={error} onRetry={onRetry} compact testId="mcp-check-error" />;
  }

  const dotColor =
    data.status === "covered"
      ? token.colorSuccess
      : data.status === "partial"
        ? token.colorWarning
        : token.colorError;

  return (
    <div className="space-y-3" data-testid="mcp-check-result">
      <Space size={8} wrap>
        <span
          className="inline-flex items-center gap-1.5 font-medium"
          data-testid="mcp-check-status"
          data-status={data.status}
        >
          <span
            aria-hidden="true"
            className="inline-block h-1.5 w-1.5 rounded-full"
            style={{ background: dotColor }}
          />
          <span>{CHECK_STATUS_LABEL[data.status]}</span>
        </span>
        {data.matched_concepts.length > 0 ? (
          <Typography.Text type="secondary">
            命中概念 {data.matched_concepts.length}
          </Typography.Text>
        ) : (
          <Typography.Text type="secondary">未命中任何开放概念</Typography.Text>
        )}
      </Space>

      {data.matched_concepts.length > 0 ? (
        <Space size={6} wrap data-testid="mcp-check-matched">
          {data.matched_concepts.map((concept) => (
            <Tag key={concept.id} style={{ marginInlineEnd: 0 }}>
              {concept.name}
            </Tag>
          ))}
        </Space>
      ) : null}

      {data.missing_terms.length > 0 ? (
        <div className="space-y-1" data-testid="mcp-check-missing">
          <Typography.Text type="secondary">缺失词</Typography.Text>
          <Space size={6} wrap>
            {data.missing_terms.map((term) => (
              <Tag key={term} style={{ marginInlineEnd: 0 }}>
                {term}
              </Tag>
            ))}
          </Space>
        </div>
      ) : null}

      {data.suggestions.length > 0 ? (
        <div className="space-y-1" data-testid="mcp-check-suggestions">
          <Typography.Text type="secondary">补充建议</Typography.Text>
          <List
            size="small"
            split
            dataSource={data.suggestions}
            renderItem={(suggestion) => (
              <List.Item className="px-0! py-1!" data-testid="mcp-check-suggestion-item">
                <Typography.Text>{suggestion}</Typography.Text>
              </List.Item>
            )}
          />
        </div>
      ) : null}
    </div>
  );
}
