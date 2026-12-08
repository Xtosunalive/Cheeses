import { toast } from "@/lib/toast";
import type { McpHttpConfig, McpStdioConfig, McpTokenCreatedResponse } from "@cheeses/shared";
import { Alert, Button, Modal, Space, Typography } from "antd";

export interface McpTokenCreatedModalProps {
  created: McpTokenCreatedResponse | null;
  onClose: () => void;
}

async function copyTextToClipboard(text: string, successMessage: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(successMessage);
  } catch {
    toast.error("复制失败，请检查浏览器剪贴板权限后重试。");
  }
}

function configJson(config: McpStdioConfig | McpHttpConfig): string {
  return JSON.stringify(config, null, 2);
}

/**
 * 签发成功一次性弹窗（v2.0 M18 / 契约 07 §4.2）：明文令牌仅在创建响应出现一次，
 * 服务端只存哈希，关闭后不可再查——弹窗常驻明示该不可逆提示，且禁用遮罩/Esc 关闭，
 * 必须经「我已保存明文」按钮显式收口。stdio/HTTP 两份复制即可用配置来自本次响应
 * （内嵌该令牌明文），与旧 connection-info 同构；明文与配置仅驻留内存与剪贴板，
 * 绝不落入库真身文件与日志。
 */
export function McpTokenCreatedModal({ created, onClose }: McpTokenCreatedModalProps) {
  return (
    <Modal
      open={created !== null}
      onOk={onClose}
      onCancel={onClose}
      title="令牌已创建（明文仅此一次）"
      width={620}
      maskClosable={false}
      keyboard={false}
      closable={false}
      destroyOnHidden
      okText="我已保存明文，关闭"
      cancelText="我已保存明文，关闭"
      footer={[
        <Button key="close" type="primary" onClick={onClose} data-testid="btn-close-created-token">
          我已保存明文，关闭
        </Button>,
      ]}
      data-testid="mcp-token-created-modal"
    >
      {created ? (
        <div className="space-y-3">
          <Alert
            type="warning"
            showIcon
            title="明文令牌仅此一次展示，关闭后不可再查（服务端只存哈希），请立即复制保存。"
            data-testid="mcp-token-once-warning"
          />
          <div className="space-y-1">
            <Typography.Text type="secondary">令牌明文</Typography.Text>
            <div>
              <Typography.Text code copyable={{ text: created.token }}>
                <span data-testid="mcp-token-created-plaintext">{created.token}</span>
              </Typography.Text>
            </div>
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
          <Typography.Text type="secondary" className="block">
            有效知识域 = 全局开放域 ∩ 本令牌绑定域；吊销该令牌后以上配置立即失效。
          </Typography.Text>
        </div>
      ) : null}
    </Modal>
  );
}
