import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { Domain } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Button, Tooltip, Typography, theme } from "antd";
import { ChevronDown, Pencil } from "lucide-react";
import { DomainDescriptionInline } from "./DomainDescriptionInline";

export interface GlossaryDomainHeaderProps {
  domain: Domain;
  isOwner: boolean;
  onAssignStewards: () => void;
  onEditDomain: () => void;
}

const STEWARD_UNASSIGNED = "未指派（默认由 Owner 兜底）";

/**
 * 知识域详情顶头（ADR-090；v3.5 M32 / ADR-110 收敛为单行）：
 * 左「维护者」胶囊（Owner 可点开指派 Steward，非 Owner 只读）+ 域说明（Owner 原地内联编辑），
 * 右上保留域信息编辑图标。不放域名大标题（页名由导航 + 面包屑承担，UI-CHECKLIST #13）。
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
  const stewardNames = (domain.steward_user_ids ?? []).map((uid) => userNameMap.get(uid) ?? uid);
  const stewardLabel = stewardNames.length === 0 ? STEWARD_UNASSIGNED : stewardNames.join("、");

  const pillStyle = {
    background: token.colorBgLayout,
    border: `1px solid ${token.colorBorderSecondary}`,
    color: token.colorTextSecondary,
  };
  const pillContent = (
    <>
      <span className="micro shrink-0">维护者：</span>
      <Typography.Text
        type="secondary"
        className="micro min-w-0"
        ellipsis={{ tooltip: stewardLabel }}
      >
        {stewardLabel}
      </Typography.Text>
    </>
  );

  return (
    <div
      className="flex items-center gap-3 pb-3"
      style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      data-testid="glossary-domain-header"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3" data-testid="domain-stewards-display">
        {isOwner ? (
          <button
            type="button"
            onClick={onAssignStewards}
            className="inline-flex max-w-[60%] shrink-0 cursor-pointer items-center gap-0 rounded-full border-0 py-0.5 pr-1.5 pl-2.5 transition-opacity hover:opacity-75"
            style={pillStyle}
            data-testid="btn-assign-stewards"
            aria-label="指派 Steward"
          >
            {pillContent}
            <ChevronDown
              className="micro ml-1 shrink-0"
              style={{ color: token.colorTextTertiary }}
              aria-hidden="true"
            />
          </button>
        ) : (
          <span
            className="inline-flex max-w-[60%] shrink-0 items-center gap-0 rounded-full py-0.5 px-2.5"
            style={pillStyle}
          >
            {pillContent}
          </span>
        )}
        <DomainDescriptionInline key={domain.id} domain={domain} isOwner={isOwner} />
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
  );
}
