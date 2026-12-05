import { Alert, Button, Tooltip, Typography, theme } from "antd";

/**
 * 文档详情页头横幅与标题条（从 DocumentDetailView 拆出保持单组件 ≤400 行）：
 * 漂移核对横幅（已核对更新基线）、动作错误就地呈现（绝不弹窗）、返回原概念与
 * PII 系统只读标记；「AI 发现」入口收进侧栏「本文概念」卡头（状态与触发动作同卡）。
 */
export function DocumentDetailHeaderBar(props: {
  readonly docTitle: string;
  readonly docStatus: "synced" | "drifted";
  readonly piiTagged?: boolean;
  readonly piiHitSummary?: string;
  readonly fromConceptId?: string;
  readonly fromConceptName?: string;
  readonly actionError?: string | null;
  readonly onDismissActionError: () => void;
  readonly onAcknowledge: () => void;
  readonly isAcknowledging: boolean;
  readonly onOpenCertifiedConcept: (conceptId: string) => void;
}) {
  const { token } = theme.useToken();
  return (
    <>
      {props.docStatus === "drifted" ? (
        <Alert
          type="warning"
          showIcon
          title="检测到原文有改动，核对无误后可更新基线。"
          data-testid="document-drifted-banner"
          action={
            <Button
              type="primary"
              size="small"
              onClick={props.onAcknowledge}
              loading={props.isAcknowledging}
              data-testid="btn-acknowledge-document"
            >
              {props.isAcknowledging ? "更新中..." : "已核对，更新基线"}
            </Button>
          }
        />
      ) : null}

      {props.actionError ? (
        <Alert
          type="error"
          showIcon
          closable
          title={props.actionError}
          onClose={props.onDismissActionError}
        />
      ) : null}

      <div
        className="flex items-center justify-between gap-3 pb-2"
        style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          {props.fromConceptId ? (
            <Button
              size="small"
              onClick={() => props.onOpenCertifiedConcept(props.fromConceptId!)}
              data-testid="btn-back-to-source-concept"
            >
              {props.fromConceptName ? `返回概念「${props.fromConceptName}」` : "返回原概念"}
            </Button>
          ) : null}
          <Typography.Title level={3} className="truncate">
            {props.docTitle}
          </Typography.Title>
          {props.piiTagged ? (
            <Tooltip
              title={
                props.piiHitSummary
                  ? `含敏感信息：${props.piiHitSummary}`
                  : "含敏感信息（系统只读标记）"
              }
            >
              {/* ADR-080 零彩底：琥珀点 + 中性小徽章替代黄底 Tag */}
              <span
                className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 text-xs"
                style={{
                  background: token.colorFillQuaternary,
                  color: token.colorTextSecondary,
                }}
                data-testid="document-detail-pii-tag"
              >
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ background: token.colorWarning }}
                />
                PII
              </span>
            </Tooltip>
          ) : null}
        </div>
      </div>
    </>
  );
}
