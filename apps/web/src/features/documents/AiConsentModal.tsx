import { Button, Modal, Typography } from "antd";

export interface AiConsentModalProps {
  open: boolean;
  confirming: boolean;
  onConsentOnce: () => void;
  onCancel: () => void;
}

/**
 * 前台单篇 AI 发现 `403 AI_CONSENT_REQUIRED` 纯原子单次确认弹窗（ADR-073 / ADR-083）：
 * 仅提供「取消」+ 主按钮「仅本次分析本文」（`one_time_consent: true`，绝不改策略）+
 * 轻链接「去语义编译配置允许范围」，与概念综述确认窗完全同构；改长期允许范围唯一出口在
 * 「设置 → 语义编译 → 允许范围」；黑名单硬拦截不进本弹窗。
 */
export function AiConsentModal({ open, confirming, onConsentOnce, onCancel }: AiConsentModalProps) {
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
            type="primary"
            loading={confirming}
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
        <div>
          <Button
            type="link"
            size="small"
            className="px-0!"
            href="#/settings/ai-discovery"
            data-testid="link-ai-consent-goto-scope"
          >
            去语义编译配置允许范围
          </Button>
        </div>
      </div>
    </Modal>
  );
}
