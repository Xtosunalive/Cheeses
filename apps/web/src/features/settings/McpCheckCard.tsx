import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { CheckAnswerableResponse, CheckAnswerableStatus } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Card, Input, List, Space, Spin, Tag, Typography } from "antd";
import { useState } from "react";

/** 预检三态标签（AC-R10-02）：covered 已覆盖 / partial 部分覆盖 / uncovered 未覆盖。 */
const CHECK_STATUS_META: Record<
  CheckAnswerableStatus,
  { label: string; color: "success" | "warning" | "error" }
> = {
  covered: { label: "已覆盖", color: "success" },
  partial: { label: "部分覆盖", color: "warning" },
  uncovered: { label: "未覆盖", color: "error" },
};

/**
 * 设置 → MCP →「可答性预检」卡（ADR-064 一卡一类）：
 * 单行框直调确定性三态预检（ADR-053），绝不造聊天对话流。
 */
export function McpCheckCard() {
  const [checkInput, setCheckInput] = useState("");
  const [submittedQuestion, setSubmittedQuestion] = useState("");

  const checkQuery = useQuery({
    queryKey: queryKeys.mcpAnswerableCheck(submittedQuestion),
    queryFn: () => apiClient.checkAnswerable({ question: submittedQuestion }),
    enabled: submittedQuestion !== "",
    // 试测动作必须实时反映知识域授权或概念变更，避免命中旧缓存
    staleTime: 0,
    gcTime: 0,
  });

  const handleRunCheck = (rawValue: string) => {
    const question = rawValue.trim();
    if (!question) return;
    if (question === submittedQuestion) {
      void checkQuery.refetch();
      return;
    }
    setSubmittedQuestion(question);
  };

  const renderCheckBody = () => {
    if (submittedQuestion === "") {
      return (
        <Typography.Text type="secondary" data-testid="mcp-check-idle">
          输入问题后点击试测。
        </Typography.Text>
      );
    }
    if (checkQuery.isPending) {
      return (
        <div className="flex justify-center py-4" data-testid="mcp-check-loading">
          <Spin />
        </div>
      );
    }
    if (checkQuery.isError || !checkQuery.data) {
      return (
        <QueryErrorState
          error={checkQuery.error}
          onRetry={() => void checkQuery.refetch()}
          compact
          testId="mcp-check-error"
        />
      );
    }

    const result: CheckAnswerableResponse = checkQuery.data;
    const statusMeta = CHECK_STATUS_META[result.status];
    return (
      <div className="space-y-3" data-testid="mcp-check-result">
        <Space size={8} wrap>
          <Tag color={statusMeta.color} data-testid="mcp-check-status" data-status={result.status}>
            {statusMeta.label}
          </Tag>
          {result.matched_concepts.length > 0 ? (
            <Typography.Text type="secondary">
              命中概念 {result.matched_concepts.length}
            </Typography.Text>
          ) : (
            <Typography.Text type="secondary">未命中任何开放概念</Typography.Text>
          )}
        </Space>
        {result.matched_concepts.length > 0 ? (
          <Space size={6} wrap data-testid="mcp-check-matched">
            {result.matched_concepts.map((concept) => (
              <Tag key={concept.id} style={{ marginInlineEnd: 0 }}>
                {concept.name}
              </Tag>
            ))}
          </Space>
        ) : null}
        {result.missing_terms.length > 0 ? (
          <div className="space-y-1" data-testid="mcp-check-missing">
            <Typography.Text type="secondary">缺失词</Typography.Text>
            <Space size={6} wrap>
              {result.missing_terms.map((term) => (
                <Tag key={term} style={{ marginInlineEnd: 0 }}>
                  {term}
                </Tag>
              ))}
            </Space>
          </div>
        ) : null}
        {result.suggestions.length > 0 ? (
          <div className="space-y-1" data-testid="mcp-check-suggestions">
            <Typography.Text type="secondary">补充建议</Typography.Text>
            <List
              size="small"
              split
              dataSource={result.suggestions}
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
  };

  return (
    <Card size="small" title="可答性预检" data-testid="mcp-check-card">
      <div className="space-y-3">
        <Input.Search
          value={checkInput}
          onChange={(e) => setCheckInput(e.target.value)}
          placeholder="输入一个问题试测，例如：Kafka 的顺序写盘是什么？"
          enterButton="试测"
          loading={submittedQuestion !== "" && checkQuery.isFetching}
          onSearch={handleRunCheck}
          aria-label="可答性预检问题输入"
          data-testid="mcp-check-input"
        />
        {renderCheckBody()}
      </div>
    </Card>
  );
}
