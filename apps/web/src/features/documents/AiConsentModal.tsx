import { Button, Modal, Typography } from "antd";

export interface AiConsentModalProps {
  open: boolean;
  /**
   * 文档父目录前缀（相对路径末段去除后的目录）；根目录文档为 null ——
   * 次按钮自动降级为「允许本文参与 AI 分析」（绝不放行全库根，契约 07 §三.9）。
   */
  dirPrefix: string | null;
  confirming: boolean;
  allowingScope: boolean;
  onConsentOnce: () => void;
  onAllowScope: () => void;
  onCancel: () => void;
}

/**
 * 前台单篇 AI 发现 `403 AI_CONSENT_REQUIRED` 就地单次确认弹窗（v1.3 ADR-073，AC-R13-06）：
 * 主按钮「仅本次分析本文」（`one_time_consent: true`，不改策略）；次按钮在有父目录时为
 * 「允许「<dir>/」目录参与 AI 分析」（先 PATCH access-policy 再自动触发发现），根目录文档
 * 降级为「允许本文参与 AI 分析」；黑名单硬拦截不进本弹窗（decision=deny 走既有错误态）。
 */
export function AiConsentModal({
  open,
  dirPrefix,
  confirming,
  allowingScope,
  onConsentOnce,
  onAllowScope,
  onCancel,
}: AiConsentModalProps) {
  return (
    <Modal
      title="允许本次发往云端分析？"
      open={open}
      onCancel={onCancel}
      width={460}
      mask={{ closable: false }}
      destroyOnHidden
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button onClick={onCancel} data-testid="btn-ai-consent-cancel">
            取消
          </Button>
          <Button
            loading={allowingScope}
            disabled={confirming}
            onClick={onAllowScope}
            data-testid="btn-ai-consent-allow-scope"
          >
            {dirPrefix ? `允许「${dirPrefix}/」目录参与 AI 分析` : "允许本文参与 AI 分析"}
          </Button>
          <Button
            type="primary"
            loading={confirming}
            disabled={allowingScope}
            onClick={onConsentOnce}
            data-testid="btn-ai-consent-once"
          >
            仅本次分析本文
          </Button>
        </div>
      }
      data-testid="ai-consent-modal"
    >
      <div className="space-y-1">
        <Typography.Paragraph className="mb-0!">
          当前文档不在「设置 → 语义编译 → 允许范围」内，是否允许将本文发送至云端模型执行 AI 发现？
        </Typography.Paragraph>
        <Typography.Text type="secondary">
          「仅本次」只放行当次并记入运行日志；命中隐私保护策略仍将自动脱敏或跳过。
        </Typography.Text>
      </div>
    </Modal>
  );
}
