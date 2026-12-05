import { ConceptStatusBadge } from "@/components/shell/StatusBadge";
import type { Certification, FormatStatus } from "@cheeses/shared";
import { Button, Tooltip, Typography, theme } from "antd";
import { ArrowLeft, Pencil, Save } from "lucide-react";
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
      <Tooltip title="保存" trigger={["hover", "focus"]}>
        <Button
          type="primary"
          aria-label="保存"
          icon={<Save />}
          onClick={onSave}
          loading={saveLoading}
          disabled={saveDisabled}
          data-testid="btn-save-concept"
        />
      </Tooltip>
      <Button
        onClick={onCancelEdit}
        disabled={cancelDisabled}
        data-testid="btn-cancel-edit-concept"
      >
        取消
      </Button>
    </>
  ) : (
    <Tooltip title="编辑" trigger={["hover", "focus"]}>
      <Button
        type="primary"
        aria-label="编辑"
        icon={<Pencil />}
        onClick={onEnterEdit}
        disabled={editDisabled}
        data-testid="btn-edit-concept"
      />
    </Tooltip>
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
        <Tooltip title="返回上一页" trigger={["hover", "focus"]}>
          <Button
            size="small"
            aria-label="返回上一页"
            icon={<ArrowLeft />}
            onClick={onBackToOrigin}
            data-testid="btn-back-to-origin"
          />
        </Tooltip>
        <Typography.Title level={3} className="truncate">
          {conceptName}
        </Typography.Title>
        <ConceptStatusBadge
          certification={certification}
          formatStatus={formatStatus}
          testId="detail-title-status-badge"
        />
        {piiTagged ? (
          <Tooltip title="来源文档含敏感信息（系统只读标记）">
            {/* ADR-080 零彩底：琥珀点 + 中性小徽章替代黄底 Tag */}
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 text-xs"
              style={{
                background: token.colorFillQuaternary,
                color: token.colorTextSecondary,
              }}
              data-testid="concept-detail-pii-tag"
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
      <div className="flex shrink-0 items-center gap-2">{actionCluster}</div>
    </div>
  );
}
