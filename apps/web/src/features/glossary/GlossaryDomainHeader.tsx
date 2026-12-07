import { DOMAIN_COLOR_HEX } from "@/lib/antd-theme";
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
 * 展示域名、描述、Domain Steward 列表及 Owner 专属「指派 Steward」「编辑域」操作。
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

  return (
    <div
      className="flex flex-wrap items-start justify-between gap-3 pb-3"
      style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      data-testid="glossary-domain-header"
    >
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ background: DOMAIN_COLOR_HEX[domain.color] }}
          />
          <Typography.Title level={4} className="m-0! truncate">
            {domain.name}
          </Typography.Title>
        </div>

        <Typography.Paragraph type="secondary" className="m-0!">
          {domain.description?.trim() || "暂无知识域描述"}
        </Typography.Paragraph>

        <div className="flex flex-wrap items-center gap-1.5" data-testid="domain-stewards-display">
          <Typography.Text type="secondary" className="micro">
            维护者：
          </Typography.Text>
          {stewardIds.length === 0 ? (
            <Typography.Text type="secondary" className="micro">
              未指派（默认由 Owner 兜底）
            </Typography.Text>
          ) : (
            stewardIds.map((uid) => (
              <Tag key={uid} color="blue">
                {userNameMap.get(uid) ?? uid}
              </Tag>
            ))
          )}
        </div>
      </div>

      {isOwner ? (
        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="small"
            icon={<UserCheck />}
            onClick={onAssignStewards}
            data-testid="btn-assign-stewards"
          >
            指派 Steward
          </Button>
          <Tooltip title="编辑">
            <Button
              size="small"
              icon={<Pencil />}
              aria-label="编辑知识域"
              onClick={onEditDomain}
              data-testid="btn-edit-domain"
            />
          </Tooltip>
        </div>
      ) : null}
    </div>
  );
}
