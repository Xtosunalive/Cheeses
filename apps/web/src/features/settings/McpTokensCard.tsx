import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { formatLocalDateTime } from "@/lib/format-time";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { clearDirtySession, setDirtySession } from "@/lib/unsaved-guard";
import {
  DEFAULT_DOMAIN_ID,
  type McpConnectionInfoResponse,
  type McpTokenCreatedResponse,
} from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Empty, Popconfirm, Result, Spin, Tooltip, Typography, theme } from "antd";
import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { McpTokenCreateForm } from "./McpTokenCreateForm";
import { McpTokenCreatedModal } from "./McpTokenCreatedModal";

export interface McpTokensCardProps {
  readonly title?: string;
  readonly info?: McpConnectionInfoResponse;
  readonly openScopeSummary?: string;
}

/**
 * 设置 → MCP →「命名令牌」卡（v3.16）：
 * 多命名 Bearer 令牌的列表（脱敏元数据，严禁展示明文）、签发（支持 0 知识域纯目录只读令牌）
 * 与逐行独立吊销（Popconfirm 防误写）。创建成功后弹一次性明文与接入命令/配置；
 * 非 Owner（403 ROLE_FORBIDDEN）按仓内既有 Result 403 无权限形态兜底。
 */
export function McpTokensCard({
  title = "命名令牌",
  info,
  openScopeSummary,
}: McpTokensCardProps = {}) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const tokensQuery = useQuery({
    queryKey: queryKeys.mcpTokens,
    queryFn: apiClient.listTokens,
  });
  const domainsQuery = useQuery({
    queryKey: queryKeys.domains,
    queryFn: apiClient.listDomains,
    staleTime: 30_000,
  });

  const [created, setCreated] = useState<McpTokenCreatedResponse | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  // 一次性明文令牌弹窗打开期间登记脏态，阻止 changes-poller 触发全量刷新而销毁明文状态。
  useEffect(() => {
    const dirtyId = "mcp-token-created-modal";
    if (created) {
      setDirtySession(dirtyId, "新签发的 MCP 一次性明文令牌");
    } else {
      clearDirtySession(dirtyId);
    }
    return () => {
      clearDirtySession(dirtyId);
    };
  }, [created]);

  const revokeMutation = useMutation({
    mutationFn: (tokenId: string) => apiClient.revokeToken(tokenId),
    onSuccess: async () => {
      toast.success("令牌已吊销，使用该令牌的客户端配置立即失效。");
      await queryClient.invalidateQueries({ queryKey: queryKeys.mcpTokens });
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "吊销令牌失败，请重试。");
    },
    onSettled: () => setRevokingId(null),
  });

  const tokens = tokensQuery.data?.tokens ?? [];
  const domainNameById = new Map(
    (domainsQuery.data?.domains ?? []).map((domain) => [domain.id, domain.name]),
  );

  const listError = tokensQuery.error;
  const isForbidden =
    listError instanceof ApiClientError &&
    (listError.status === 403 || listError.code === "ROLE_FORBIDDEN");

  return (
    <Card size="small" title={title} data-testid="mcp-tokens-card">
      {tokensQuery.isPending ? (
        <div className="flex justify-center py-6">
          <Spin />
        </div>
      ) : isForbidden ? (
        // 非 Owner 兜底（契约 07 §4.3：/api/mcp/tokens 仅 Owner，非 Owner 返 403 ROLE_FORBIDDEN）：
        // 沿仓内既有 Result 403 无权限形态（SettingsLayout 同款文案语义）。
        <Result
          status="403"
          title="仅系统所有者（Owner）可管理命名令牌"
          subTitle="签发与吊销属系统级设置，请使用 Owner 账号操作。"
          data-testid="mcp-tokens-forbidden"
        />
      ) : listError ? (
        <QueryErrorState
          error={listError}
          onRetry={() => void tokensQuery.refetch()}
          compact
          testId="mcp-tokens-error"
        />
      ) : (
        <div className="space-y-3">
          {tokens.length === 0 ? (
            <div className="py-4" data-testid="mcp-tokens-empty">
              <Empty description="暂无命名令牌" styles={{ image: { height: 48 } }} />
            </div>
          ) : (
            <div className="space-y-2" data-testid="mcp-tokens-list">
              {tokens.map((info) => {
                const parsedExpiresAt = info.expires_at ? Date.parse(info.expires_at) : Number.NaN;
                const isExpired =
                  info.status === "active" &&
                  !Number.isNaN(parsedExpiresAt) &&
                  parsedExpiresAt <= Date.now();
                const dotColor =
                  info.status === "revoked"
                    ? token.colorTextQuaternary
                    : isExpired
                      ? token.colorWarning
                      : token.colorSuccess;
                const statusLabel =
                  info.status === "revoked" ? "已吊销" : isExpired ? "已过期" : "启用";
                return (
                  <div
                    key={info.token_id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] px-3 py-2"
                    style={{
                      background: token.colorFillQuaternary,
                      border: `1px solid ${token.colorBorderSecondary}`,
                    }}
                    data-testid={`mcp-token-item-${info.token_id}`}
                    data-token-status={info.status}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <Typography.Text strong className="truncate">
                          {info.name}
                        </Typography.Text>
                        <span
                          className="micro inline-flex items-center gap-1.5"
                          style={{
                            color: isExpired ? token.colorText : token.colorTextSecondary,
                          }}
                          data-testid={
                            isExpired
                              ? `mcp-token-expired-${info.token_id}`
                              : `mcp-token-status-${info.token_id}`
                          }
                        >
                          <span
                            aria-hidden="true"
                            className="inline-block h-1.5 w-1.5 rounded-full"
                            style={{ background: dotColor }}
                          />
                          {statusLabel}
                        </span>
                      </div>
                      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
                        <Typography.Text type="secondary" className="truncate">
                          {info.scoped_domain_ids.length > 0
                            ? `开放域：${info.scoped_domain_ids
                                .map((id) => domainNameById.get(id) ?? id)
                                .join("、")}`
                            : (openScopeSummary ?? "仅已开放目录原段（不含概念分组）")}
                        </Typography.Text>
                        <Typography.Text type="secondary" className="shrink-0">
                          创建：{formatLocalDateTime(info.created_at)}
                        </Typography.Text>
                        <Typography.Text
                          type="secondary"
                          className="shrink-0"
                          data-testid={`mcp-token-last-used-${info.token_id}`}
                        >
                          {info.last_used_at
                            ? `最近使用：${formatLocalDateTime(info.last_used_at)}`
                            : "从未使用"}
                        </Typography.Text>
                        <Typography.Text
                          type="secondary"
                          className="shrink-0"
                          data-testid={`mcp-token-expires-at-${info.token_id}`}
                        >
                          {info.expires_at
                            ? `到期：${formatLocalDateTime(info.expires_at)}`
                            : "永不过期"}
                        </Typography.Text>
                      </div>
                    </div>
                    {info.status === "active" ? (
                      <Popconfirm
                        title="确认吊销该令牌？"
                        description="使用该令牌的客户端配置将立即失效（不影响其他令牌）。"
                        okText="确认吊销"
                        cancelText="取消"
                        okButtonProps={{ danger: true, loading: revokingId === info.token_id }}
                        onConfirm={() => {
                          setRevokingId(info.token_id);
                          revokeMutation.mutate(info.token_id);
                        }}
                      >
                        <Tooltip title="吊销" trigger={["hover", "focus"]}>
                          <Button
                            type="text"
                            danger
                            size="small"
                            icon={<Trash2 />}
                            aria-label="吊销"
                            disabled={revokeMutation.isPending}
                            data-testid={`btn-revoke-token-${info.token_id}`}
                          />
                        </Tooltip>
                      </Popconfirm>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}

          <div
            className="pt-3"
            style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
            data-testid="mcp-token-create-section"
          >
            <McpTokenCreateForm
              domains={(domainsQuery.data?.domains ?? []).filter(
                (domain) => domain.id !== DEFAULT_DOMAIN_ID,
              )}
              domainsLoading={domainsQuery.isLoading}
              onCreated={setCreated}
            />
          </div>
        </div>
      )}

      <McpTokenCreatedModal
        created={created}
        info={info}
        openScopeSummary={openScopeSummary}
        onClose={() => setCreated(null)}
      />
    </Card>
  );
}
