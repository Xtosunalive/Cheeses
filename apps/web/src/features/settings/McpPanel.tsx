import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type {
  CheckAnswerableResponse,
  CheckAnswerableStatus,
  McpConnectionInfoResponse,
  McpToolName,
} from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Card,
  Input,
  List,
  Popconfirm,
  Space,
  Spin,
  Statistic,
  Tag,
  Typography,
} from "antd";
import { useState } from "react";

/**
 * 设置 → MCP（ADR-056 单职责独立子页，v1.0 M10 上线挂出；无主卡标题，页名由导航+面包屑承担）：
 * - 概览卡：开放知识域数、开放已确认概念数与 7 只读工具中文短名清单（零黑话）；
 * - 令牌卡：脱敏展示、复制令牌明文、复制 stdio/HTTP 两份复制即可用配置、
 *   重置令牌（Popconfirm 明写「已复制的旧配置将立即失效」后果，rotate 响应即整页刷新）；
 * - 预检卡：单行框直调确定性三态预检，绝不造聊天对话流（ADR-053）。
 * 响应体内嵌真实令牌仅驻留内存用于复制，严禁落库真身文件或写日志（契约 07 §2.2）。
 */

/** 7 只读工具的中文短名（与 MCP_TOOL_NAMES 顺序一一对应；名称即语义，不再括号复述用途）。 */
const TOOL_LABELS: Record<McpToolName, string> = {
  check_readiness: "连接就绪探测",
  check_answerable: "可答性预检",
  search_concepts: "概念搜索",
  get_concept: "概念详情",
  get_concept_relations: "概念关系",
  get_concept_evidence: "出处证据",
  get_source_excerpt: "原文片段",
};

/** 预检三态标签（AC-R10-02）：covered 已覆盖 / partial 部分覆盖 / uncovered 未覆盖。 */
const CHECK_STATUS_META: Record<
  CheckAnswerableStatus,
  { label: string; color: "success" | "warning" | "error" }
> = {
  covered: { label: "已覆盖", color: "success" },
  partial: { label: "部分覆盖", color: "warning" },
  uncovered: { label: "未覆盖", color: "error" },
};

/** 从复制即可用配置中提取令牌明文（stdio env 为契约首选，HTTP Authorization 头兜底解析）。 */
function extractPlainToken(info: McpConnectionInfoResponse): string {
  const envToken = info.stdio_config.env.CHEESES_MCP_BEARER_TOKEN;
  if (envToken) return envToken;
  const authorization = info.http_config.headers.Authorization ?? "";
  return authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : authorization;
}

/** 两份客户端配置 JSON（stdio 适合 Claude Desktop 等桌面客户端，HTTP 适合本机网络调用）。 */
function buildClientConfigJson(info: McpConnectionInfoResponse): string {
  return JSON.stringify(
    { stdio_config: info.stdio_config, http_config: info.http_config },
    null,
    2,
  );
}

async function copyTextToClipboard(text: string, successMessage: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(successMessage);
  } catch {
    toast.error("复制失败，请检查浏览器剪贴板权限后重试。");
  }
}

export function McpPanel() {
  const queryClient = useQueryClient();
  const [checkInput, setCheckInput] = useState("");
  const [submittedQuestion, setSubmittedQuestion] = useState("");

  const infoQuery = useQuery({
    queryKey: queryKeys.mcpConnectionInfo,
    queryFn: apiClient.getConnectionInfo,
  });

  const rotateMutation = useMutation({
    mutationFn: apiClient.rotateToken,
    onSuccess: async (res) => {
      // 契约：rotate 响应即 connection-info 完整形态，直接整页刷新脱敏令牌与两份配置。
      queryClient.setQueryData(queryKeys.mcpConnectionInfo, res);
      toast.success("令牌已重置，已复制的旧配置将立即失效，请重新复制配置。");
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "重置令牌失败，请重试。");
    },
  });

  const checkQuery = useQuery({
    queryKey: queryKeys.mcpAnswerableCheck(submittedQuestion),
    queryFn: () => apiClient.checkAnswerable({ question: submittedQuestion }),
    enabled: submittedQuestion !== "",
    // 试测动作必须实时反映知识域授权或概念变更，避免命中旧缓存
    staleTime: 0,
    gcTime: 0,
  });

  if (infoQuery.isPending) {
    return (
      <div className="space-y-4" data-testid="settings-mcp-panel">
        <Card size="small" data-testid="mcp-overview-card">
          <div className="flex justify-center py-6">
            <Spin />
          </div>
        </Card>
      </div>
    );
  }

  if (infoQuery.isError) {
    return (
      <div className="space-y-4" data-testid="settings-mcp-panel">
        <Card size="small" data-testid="mcp-overview-card">
          <QueryErrorState
            error={infoQuery.error}
            onRetry={() => void infoQuery.refetch()}
            compact
            testId="mcp-connection-error"
          />
        </Card>
      </div>
    );
  }

  const info = infoQuery.data;
  const plainToken = info ? extractPlainToken(info) : "";
  const isEmptyScope =
    info !== undefined &&
    info.authorized_domains_count === 0 &&
    info.authorized_concepts_count === 0;

  const handleCopyToken = () => {
    if (!info || !plainToken) return;
    void copyTextToClipboard(plainToken, "令牌明文已复制，请仅在受信任的本机客户端中使用。");
  };

  const handleCopyConfig = () => {
    if (!info) return;
    void copyTextToClipboard(
      buildClientConfigJson(info),
      "两份客户端配置已复制，可直接粘贴给本机客户端。",
    );
  };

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
    <div className="space-y-4" data-testid="settings-mcp-panel">
      <Card size="small" data-testid="mcp-overview-card">
        <div className="space-y-3">
          <Space size={40} wrap data-testid="mcp-overview-stats">
            <Statistic
              title="开放知识域"
              value={info.authorized_domains_count}
              suffix="个"
              data-testid="mcp-domains-count"
            />
            <Statistic
              title="开放已确认概念"
              value={info.authorized_concepts_count}
              suffix="个"
              data-testid="mcp-concepts-count"
            />
          </Space>
          {isEmptyScope ? (
            <Typography.Text type="secondary" className="block" data-testid="mcp-empty-scope">
              开放范围为空，客户端可连接但检索不到概念，可在知识域页调整授权。
            </Typography.Text>
          ) : null}
          <div className="space-y-1">
            <Typography.Text type="secondary">只读工具</Typography.Text>
            <List
              size="small"
              split
              dataSource={info.tools}
              renderItem={(toolName) => (
                <List.Item className="px-0! py-1!" data-testid="mcp-tool-item" data-tool={toolName}>
                  <div className="flex min-w-0 items-center gap-3">
                    <Typography.Text code>{toolName}</Typography.Text>
                    <Typography.Text type="secondary" className="min-w-0 flex-1">
                      {TOOL_LABELS[toolName]}
                    </Typography.Text>
                  </div>
                </List.Item>
              )}
            />
          </div>
        </div>
      </Card>

      <Card size="small" data-testid="mcp-token-card">
        <div className="space-y-3">
          <div className="space-y-1">
            <Typography.Text type="secondary">本机访问令牌</Typography.Text>
            <div>
              <Typography.Text code data-testid="mcp-token-masked">
                {info.token_masked}
              </Typography.Text>
            </div>
          </div>
          <Space size={8} wrap>
            <Button
              size="small"
              onClick={handleCopyToken}
              disabled={!plainToken}
              data-testid="mcp-copy-token"
            >
              复制令牌明文
            </Button>
            <Button size="small" onClick={handleCopyConfig} data-testid="mcp-copy-config">
              复制配置
            </Button>
            <Popconfirm
              title="确认重置本机令牌？"
              description="已复制的旧配置将立即失效，重置后请重新复制配置给本机客户端。"
              okText="重置"
              cancelText="取消"
              okButtonProps={{ danger: true, loading: rotateMutation.isPending }}
              onConfirm={() => rotateMutation.mutate()}
            >
              <Button danger size="small" data-testid="mcp-reset-token">
                重置令牌
              </Button>
            </Popconfirm>
          </Space>
          <Typography.Text type="secondary" className="block">
            配置含 stdio 与 HTTP 两份 JSON，内嵌当前令牌。
          </Typography.Text>
        </div>
      </Card>

      <Card size="small" data-testid="mcp-check-card">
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
    </div>
  );
}
