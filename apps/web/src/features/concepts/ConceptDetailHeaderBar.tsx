import { ConceptStatusBadge } from "@/components/shell/StatusBadge";
import { ArrowLeftOutlined, EditOutlined, SaveOutlined } from "@ant-design/icons";
import type { Certification, FormatStatus } from "@cheeses/shared";
import { Button, Tag, Tooltip, Typography, theme } from "antd";
import type { ReactNode } from "react";

export interface ConceptDetailHeaderBarProps {
  variant: "page" | "drawer";
  editMode: boolean;
  conceptName: string;
  certification: Certification;
  formatStatus: FormatStatus;
  piiTagged?: boolean;
  editDisabled: boolean;
  saveDisabled: boolean;
  saveLoading: boolean;
  cancelDisabled: boolean;
  onBackToOrigin: () => void;
  onEnterEdit: () => void;
  onSave: () => void;
  onCancelEdit: () => void;
}

/**
 * Top action bar of the concept detail page: `← 返回上一页` + title + status badge,
 * then the mode-exclusive cluster (read: 编辑; edit: 保存 + 取消) per ADR-037.
 */
export function ConceptDetailHeaderBar({
  variant,
  editMode,
  conceptName,
  certification,
  formatStatus,
  piiTagged,
  editDisabled,
  saveDisabled,
  saveLoading,
  cancelDisabled,
  onBackToOrigin,
  onEnterEdit,
  onSave,
  onCancelEdit,
}: ConceptDetailHeaderBarProps): ReactNode {
  const { token } = theme.useToken();

  const actionCluster = editMode ? (
    <>
      <Button
        type="primary"
        icon={<SaveOutlined />}
        onClick={onSave}
        loading={saveLoading}
        disabled={saveDisabled}
        data-testid="btn-save-concept"
      >
        {saveLoading ? "保存中..." : "保存"}
      </Button>
      <Button
        onClick={onCancelEdit}
        disabled={cancelDisabled}
        data-testid="btn-cancel-edit-concept"
      >
        取消
      </Button>
    </>
  ) : (
    <Button
      type="primary"
      icon={
        <span aria-hidden="true">
          <EditOutlined />
        </span>
      }
      onClick={onEnterEdit}
      disabled={editDisabled}
      data-testid="btn-edit-concept"
    >
      编辑
    </Button>
  );

  if (variant === "drawer") {
    return (
      <div
        className="flex items-center justify-between gap-2 pb-2"
        style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <span style={{ color: token.colorTextTertiary }}>
          {editMode
            ? "保存后同步概念页，自由正文区原样保留"
            : "独立分框只读态，点「编辑」进入表单态"}
        </span>
        <div className="flex shrink-0 items-center gap-2">{actionCluster}</div>
      </div>
    );
  }

  return (
    <div
      className="flex items-center justify-between gap-3 pb-3"
      style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <Button
          size="small"
          icon={<ArrowLeftOutlined />}
          onClick={onBackToOrigin}
          data-testid="btn-back-to-origin"
        >
          返回上一页
        </Button>
        <Typography.Title level={4} className="truncate">
          {conceptName}
        </Typography.Title>
        <ConceptStatusBadge
          certification={certification}
          formatStatus={formatStatus}
          testId="detail-title-status-badge"
        />
        {piiTagged ? (
          <Tooltip title="来源文档含敏感信息（系统只读标记）">
            <Tag
              color="warning"
              className="shrink-0"
              style={{ marginInlineEnd: 0 }}
              data-testid="concept-detail-pii-tag"
            >
              PII
            </Tag>
          </Tooltip>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">{actionCluster}</div>
    </div>
  );
}
