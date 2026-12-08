import { DocumentStatusBadge, PiiBadge } from "@/components/shell/StatusBadge";
import { Alert, Button, Switch, Tooltip, Typography, theme } from "antd";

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
  /** v1.4（ADR-086）：速收模式（会话级，默认关；开启后划词松手即暂存待确认概念，不弹工具条）。 */
  readonly quickStashMode?: boolean;
  readonly onQuickStashModeChange?: (next: boolean) => void;
  /** v3.0 M22（方案 1）：本文最近一次语义发现失败的简明原因；有值时页头呈单行告警并支持原地重跑。 */
  readonly discoveryError?: string | null;
  readonly isRetryingDiscovery?: boolean;
  readonly onRetryDiscovery?: () => void;
  readonly onOpenLogs?: () => void;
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

      {props.discoveryError ? (
        <Alert
          type="error"
          showIcon
          title={`上次 AI 发现失败：${props.discoveryError}`}
          data-testid="document-discovery-failed-banner"
          action={
            <div className="flex items-center gap-1">
              {props.onRetryDiscovery ? (
                <Button
                  size="small"
                  loading={props.isRetryingDiscovery}
                  onClick={props.onRetryDiscovery}
                  data-testid="btn-retry-document-discovery"
                >
                  重试发现
                </Button>
              ) : null}
              {props.onOpenLogs ? (
                <Button
                  type="link"
                  size="small"
                  onClick={props.onOpenLogs}
                  data-testid="btn-goto-discovery-logs"
                >
                  运行日志
                </Button>
              ) : null}
            </div>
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
        className="flex items-center justify-between gap-3 pb-3"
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
          <DocumentStatusBadge status={props.docStatus} testId="doc-detail-status-badge" />
          {props.piiTagged ? (
            <PiiBadge
              tooltip={
                props.piiHitSummary
                  ? `含敏感信息：${props.piiHitSummary}`
                  : "含敏感信息（系统只读标记）"
              }
              testId="document-detail-pii-tag"
            />
          ) : null}
          {props.onQuickStashModeChange ? (
            <>
              <span
                className="mx-0.5 h-3.5 w-px shrink-0"
                style={{ background: token.colorBorderSecondary }}
                aria-hidden="true"
              />
              <Tooltip title="速收模式：划词松手即暂存为待确认概念，不弹工具条（仅本次阅读生效）">
                <span className="inline-flex shrink-0 items-center gap-1.5 select-none">
                  <Switch
                    size="small"
                    checked={props.quickStashMode === true}
                    onChange={props.onQuickStashModeChange}
                    aria-label="速收模式"
                    data-testid="toggle-quick-stash-mode"
                  />
                  <span style={{ color: token.colorTextSecondary }}>速收</span>
                </span>
              </Tooltip>
            </>
          ) : null}
        </div>
      </div>
    </>
  );
}
