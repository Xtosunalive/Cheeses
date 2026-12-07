import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { Domain } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Button, Tag, Tooltip, Typography, theme } from "antd";
import { Pencil, UserCheck } from "lucide-react";

export interface GlossaryDomainHeaderProps {
  domain: Domain;
  isOwner: boolean;
  onAssignStewards: () => void;
  onEditDomain: () => void;
}

/**
 * 知识域详情顶头（ADR-090）：
 * 第 1 行展示「维护者：」+ 可点击指派 Steward 入口与右侧域信息编辑图标；
 * 第 2 行展示域描述，移除主内容区重复大标题。
 */
export function GlossaryDomainHeader({
  domain,
  isOwner,
  onAssignStewards,
  onEditDomain,
}: GlossaryDomainHeaderProps) {
  const { token } = theme.useToken();
  const orgUsersQuery = useQuery({
    queryKey: queryKeys.orgUsers,
    queryFn: apiClient.listOrgUsers,
    staleTime: 60_000,
  });

  const userNameMap = new Map((orgUsersQuery.data?.users ?? []).map((u) => [u.user_id, u.name]));
  const stewardIds = domain.steward_user_ids ?? [];

  const stewardContent =
    stewardIds.length === 0 ? (
      <Typography.Text type="secondary" className="micro">
        未指派（默认由 Owner 兜底）
      </Typography.Text>
    ) : (
      stewardIds.map((uid) => (
        <Tag key={uid} color="blue" className="m-0!">
          {userNameMap.get(uid) ?? uid}
        </Tag>
      ))
    );

  return (
    <div
      className="flex flex-col gap-1.5 pb-3"
      style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      data-testid="glossary-domain-header"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" data-testid="domain-stewards-display">
          <Typography.Text type="secondary" className="micro">
            维护者：
          </Typography.Text>
          {isOwner ? (
            <button
              type="button"
              onClick={onAssignStewards}
              className="inline-flex cursor-pointer flex-wrap items-center gap-1.5 rounded border-0 bg-transparent px-1.5 py-0.5 transition-colors hover:bg-black/5"
              data-testid="btn-assign-stewards"
              aria-label="指派 Steward"
            >
              {stewardContent}
              <UserCheck className="h-3.5 w-3.5" style={{ color: token.colorTextTertiary }} />
            </button>
          ) : (
            <div className="inline-flex flex-wrap items-center gap-1.5">{stewardContent}</div>
          )}
        </div>

        {isOwner ? (
          <Tooltip title="编辑知识域信息">
            <Button
              size="small"
              icon={<Pencil />}
              aria-label="编辑知识域"
              onClick={onEditDomain}
              data-testid="btn-edit-domain"
            />
          </Tooltip>
        ) : null}
      </div>

      <Typography.Paragraph type="secondary" className="m-0!">
        {domain.description?.trim() || "暂无知识域描述"}
      </Typography.Paragraph>
    </div>
  );
}
