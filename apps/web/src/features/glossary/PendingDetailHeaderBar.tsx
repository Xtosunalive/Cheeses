import { ConceptStatusBadge, PiiBadge } from "@/components/shell/StatusBadge";
import { useAuthorDisplay } from "@/lib/author-display";
import type { PendingConceptDetailResponse } from "@cheeses/shared";
import { Button, Tooltip, Typography, theme } from "antd";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";

export interface PendingDetailHeaderBarProps {
  data: PendingConceptDetailResponse;
  /** 表单草稿名优先于候选名（输入即回显）。 */
  name: string;
  mode: "page" | "drawer";
  actionButtons: ReactNode;
  onBackToOrigin?: () => void;
}

/**
 * 待确认候选详情头栏（v1.4 ADR-075 页头 / M14b，自 PendingConceptDetail 拆出守 400 行）：
 * 页面态 = 返回 + 标题 + 状态徽章 + 作者消歧 + 行内动作；抽屉态 = 徽章 + 作者消歧紧凑行。
 * v2.0 M18（R18 / AC-R18-01）：归属作者按 `姓名（部门 · 角色）` 消歧，无主候选或
 * 组织数据缺失时退化不渲染，绝不伪造部门角色。
 */
export function PendingDetailHeaderBar({
  data,
  name,
  mode,
  actionButtons,
  onBackToOrigin,
}: PendingDetailHeaderBarProps) {
  const { token } = theme.useToken();
  const { displayAuthor } = useAuthorDisplay();
  const ownerText = displayAuthor(data.owner_user_id);

  const ownerDisplay = ownerText ? (
    <Typography.Text type="secondary" className="shrink-0" data-testid="pending-owner-display">
      归属作者：{ownerText}
    </Typography.Text>
  ) : null;

  if (mode === "drawer") {
    return (
      <div
        className="flex items-center justify-between gap-2 pb-2"
        style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <ConceptStatusBadge
            certification="pending"
            formatStatus="valid"
            testId="detail-status-badge"
          />
          {data.pii_tagged ? <PiiBadge testId="concept-detail-pii-tag" /> : null}
          {ownerDisplay}
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex items-center justify-between gap-3 pb-3"
      style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {onBackToOrigin ? (
          <Tooltip title="返回上一页" trigger={["hover", "focus"]}>
            <Button
              size="small"
              aria-label="返回上一页"
              icon={<ArrowLeft />}
              onClick={onBackToOrigin}
              data-testid="btn-back-to-origin"
            />
          </Tooltip>
        ) : null}
        <Typography.Title level={3} className="truncate">
          {name || data.name}
        </Typography.Title>
        <ConceptStatusBadge
          certification="pending"
          formatStatus="valid"
          testId="detail-status-badge"
        />
        {data.pii_tagged ? <PiiBadge testId="concept-detail-pii-tag" /> : null}
        {ownerDisplay}
      </div>
      {actionButtons}
    </div>
  );
}
