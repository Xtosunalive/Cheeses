import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { McpConnectionInfoResponse } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Popconfirm, Space, Tooltip, Typography } from "antd";

export interface McpTokenCardProps {
  info: McpConnectionInfoResponse;
}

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

/**
 * 设置 → MCP →「访问令牌与配置」卡（ADR-064 一卡一类）：
 * 脱敏展示令牌、复制令牌明文、复制 stdio/HTTP 两份复制即可用配置、
 * 重置令牌（Popconfirm 明写「已复制的旧配置将立即失效」后果，rotate 响应即整页刷新）。
 * 明文令牌只走剪贴板，绝不进入 DOM、落库真身文件或写日志（契约 07 §2.2）。
 */
export function McpTokenCard({ info }: McpTokenCardProps) {
  const queryClient = useQueryClient();
  const plainToken = extractPlainToken(info);

  const rotateMutation = useMutation({
    mutationFn: apiClient.rotateToken,
    onSuccess: (res) => {
      // 契约：rotate 响应即 connection-info 完整形态，直接整页刷新脱敏令牌与两份配置。
      queryClient.setQueryData(queryKeys.mcpConnectionInfo, res);
      toast.success("令牌已重置，已复制的旧配置将立即失效，请重新复制配置。");
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "重置令牌失败，请重试。");
    },
  });

  const handleCopyToken = () => {
    if (!plainToken) return;
    void copyTextToClipboard(plainToken, "令牌明文已复制，请仅在受信任的本机客户端中使用。");
  };

  const handleCopyConfig = () => {
    void copyTextToClipboard(
      buildClientConfigJson(info),
      "两份客户端配置已复制，可直接粘贴给本机客户端。",
    );
  };

  return (
    <Card size="small" title="访问令牌与配置" data-testid="mcp-token-card">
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
          <Tooltip
            title="配置含 stdio 与 HTTP 两份 JSON，内嵌当前令牌。"
            trigger={["hover", "focus"]}
          >
            <Button size="small" onClick={handleCopyConfig} data-testid="mcp-copy-config">
              复制配置
            </Button>
          </Tooltip>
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
      </div>
    </Card>
  );
}
