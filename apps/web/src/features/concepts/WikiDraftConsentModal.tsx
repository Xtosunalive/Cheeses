import { Button, Modal, Typography } from "antd";

export interface WikiDraftConsentModalProps {
  open: boolean;
  conceptName: string;
  confirming: boolean;
  onConsentOnce: () => void;
  onCancel: () => void;
}

/**
 * 概念页「AI 起草综述」`403 AI_CONSENT_REQUIRED` 单次确认弹窗（v1.3 ADR-073，AC-R13-06）：
 * 概念可能引用多篇不同目录文档，弹窗仅提供「取消」+ 主按钮「仅本次起草综述」
 * （`one_time_consent: true`，不改策略）+ 轻链接「去语义编译配置允许范围」；
 * **绝不提供一键加目录按钮**以防误扩权（契约 07 §三.9）。
 */
export function WikiDraftConsentModal({
  open,
  conceptName,
  confirming,
  onConsentOnce,
  onCancel,
}: WikiDraftConsentModalProps) {
  return (
    <Modal
      title="允许本次发往云端起草综述？"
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
            仅本次起草综述
          </Button>
        </div>
      }
      data-testid="ai-consent-modal"
    >
      <div className="space-y-1">
        <Typography.Paragraph className="mb-0!">
          概念「{conceptName}」可能引用多篇不同目录的文档，且不在「设置 → 语义编译 → 允许范围」内。
        </Typography.Paragraph>
        <Typography.Text type="secondary">
          「仅本次」只放行当次起草并记入运行日志；如需长期放行，请逐篇核对目录后手动配置允许范围。
        </Typography.Text>
        <div>
          <Button type="link" size="small" className="px-0!" href="#/settings/ai-discovery">
            去语义编译配置允许范围
          </Button>
        </div>
      </div>
    </Modal>
  );
}
