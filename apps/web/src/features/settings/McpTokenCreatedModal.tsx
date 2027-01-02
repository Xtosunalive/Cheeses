import { toast } from "@/lib/toast";
import type {
  McpConnectionInfoResponse,
  McpHttpConfig,
  McpStdioConfig,
  McpTokenCreatedResponse,
} from "@cheeses/shared";
import { Alert, Button, Modal, Segmented, Space, Typography, theme } from "antd";
import { Check, Copy } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { buildQuickConnectPayloads } from "./McpQuickConnectCard";

export interface McpTokenCreatedModalProps {
  created: McpTokenCreatedResponse | null;
  info?: McpConnectionInfoResponse | null;
  openScopeSummary?: string;
  onClose: () => void;
}

type ModalPayloadTab = "cli" | "json";

async function copyTextToClipboard(text: string, successMessage: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(successMessage);
    return true;
  } catch {
    toast.error("复制失败，请检查浏览器剪贴板权限后重试。");
    return false;
  }
}

function configJson(config: McpStdioConfig | McpHttpConfig): string {
  return JSON.stringify(config, null, 2);
}

function resolveConnectionInfoFallback(
  created: McpTokenCreatedResponse,
  info?: McpConnectionInfoResponse | null,
): McpConnectionInfoResponse {
  if (info) return info;
  return {
    token_masked: "",
    stdio_config: created.stdio_config,
    http_config: created.http_config,
    authorized_domains_count: 0,
    authorized_concepts_count: 0,
    tools: [],
  };
}

/**
 * 签发成功一次性弹窗（v3.16）：明文令牌仅在创建响应出现一次，服务端只存哈希，关闭后不可再查。
 * 禁用遮罩与 Esc 关闭，必须经「我已复制，关闭」按钮显式收口；所有令牌拼接仅在内存中完成。
 */
export function McpTokenCreatedModal({
  created,
  info,
  openScopeSummary,
  onClose,
}: McpTokenCreatedModalProps) {
  const { token } = theme.useToken();
  const [modalTab, setModalTab] = useState<ModalPayloadTab>("cli");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (created) {
      setModalTab("cli");
      setCopied(false);
    }
  }, [created]);

  const payloads = useMemo(() => {
    if (!created) return null;
    const baseInfo = resolveConnectionInfoFallback(created, info);
    return buildQuickConnectPayloads(baseInfo, created.token);
  }, [created, info]);

  const activePayload = payloads
    ? modalTab === "cli"
      ? payloads.cliCommand
      : payloads.mcpJsonText
    : "";
  const copyLabel = copied ? "已复制" : modalTab === "cli" ? "复制命令" : "复制配置";

  return (
    <Modal
      open={created !== null}
      onOk={onClose}
      onCancel={onClose}
      title="访问令牌已生成"
      width={620}
      maskClosable={false}
      keyboard={false}
      closable={false}
      destroyOnHidden
      footer={[
        <Button key="close" type="primary" onClick={onClose} data-testid="btn-close-created-token">
          我已复制，关闭
        </Button>,
      ]}
      data-testid="mcp-token-created-modal"
    >
      {created ? (
        <div className="space-y-3 pt-1">
          <Alert
            type="warning"
            showIcon
            title="完整令牌仅显示这一次，关闭后无法再次查看，也不会保存到本地。"
            data-testid="mcp-token-once-warning"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <Segmented<ModalPayloadTab>
              size="small"
              value={modalTab}
              onChange={(next) => {
                setModalTab(next);
                setCopied(false);
              }}
              options={[
                { label: "Claude Code 命令", value: "cli" },
                { label: ".mcp.json 配置", value: "json" },
              ]}
              aria-label="接入配置格式切换"
              data-testid="mcp-token-once-tabs"
            />
            <Button
              size="small"
              type="primary"
              icon={copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              onClick={async () => {
                const ok = await copyTextToClipboard(
                  activePayload,
                  modalTab === "cli" ? "已复制 Claude Code 命令" : "已复制 .mcp.json 配置",
                );
                if (ok) setCopied(true);
              }}
              data-testid="btn-copy-token-once-payload"
            >
              {copyLabel}
            </Button>
          </div>

          <pre
            className="micro m-0 whitespace-pre-wrap break-all rounded-[6px] p-3 font-mono leading-relaxed"
            style={{
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
              color: token.colorText,
            }}
            data-testid="mcp-token-once-payload"
          >
            {activePayload}
          </pre>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <Typography.Text type="secondary" className="micro shrink-0">
                令牌明文：
              </Typography.Text>
              <Typography.Text code copyable={{ text: created.token }} className="micro">
                <span data-testid="mcp-token-created-plaintext">{created.token}</span>
              </Typography.Text>
            </div>
            <Space size={8} wrap>
              <Button
                size="small"
                onClick={() => {
                  void copyTextToClipboard(
                    configJson(created.stdio_config),
                    "stdio 配置已复制，可直接粘贴给桌面客户端。",
                  );
                }}
                data-testid="btn-copy-token-stdio-config"
              >
                复制 stdio 配置
              </Button>
              <Button
                size="small"
                onClick={() => {
                  void copyTextToClipboard(
                    configJson(created.http_config),
                    "HTTP 配置已复制，可直接粘贴给本机网络客户端。",
                  );
                }}
                data-testid="btn-copy-token-http-config"
              >
                复制 HTTP 配置
              </Button>
            </Space>
          </div>

          <Typography.Text
            type="secondary"
            className="micro block"
            data-testid="mcp-token-once-scope"
          >
            {openScopeSummary ??
              "仅在有效知识域与已开放目录范围内只读访问；吊销该令牌后以上配置立即失效。"}
          </Typography.Text>
        </div>
      ) : null}
    </Modal>
  );
}
