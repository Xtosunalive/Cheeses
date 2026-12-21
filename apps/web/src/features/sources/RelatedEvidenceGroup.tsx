import { EvidenceGroupStatusBadge } from "@/components/shell/StatusBadge";
import { Button, Tooltip, Typography, theme } from "antd";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import { type RelatedEvidenceContext, RelatedEvidenceMemberRow } from "./RelatedEvidenceMemberRow";
import type { EvidenceGroupPreview, EvidenceMemberPreview } from "./mock-related-evidence";

const MEMBER_LIMIT = 5;
const GAP_LIMIT = 3;

function dateRangeLabel(group: EvidenceGroupPreview): string {
  const dates = group.members
    .map((member) => member.date)
    .filter((date): date is string => date !== null)
    .sort();
  const first = dates[0];
  const last = dates[dates.length - 1];
  if (first === undefined || last === undefined) {
    return "日期未知";
  }
  return first === last ? first : `${first} 至 ${last}`;
}

function GroupStateLabel({ group }: { group: EvidenceGroupPreview }) {
  const { token } = theme.useToken();
  if (group.state.kind === "status") {
    return <EvidenceGroupStatusBadge status={group.state.status} />;
  }
  return <span style={{ color: token.colorTextSecondary }}>{group.state.label}</span>;
}

function GapBox({ gaps }: { gaps: string[] }) {
  const { token } = theme.useToken();
  return (
    <div
      className="space-y-1 rounded px-2.5 py-2"
      style={{ background: token.colorFillQuaternary }}
      data-testid="evidence-gaps"
    >
      <span className="micro block font-medium" style={{ color: token.colorTextSecondary }}>
        缺口
      </span>
      {gaps.slice(0, GAP_LIMIT).map((gap) => (
        <Typography.Text key={gap} className="block" style={{ color: token.colorText }}>
          {gap}
        </Typography.Text>
      ))}
    </div>
  );
}

/**
 * 一组相关证据（契约 07 E5–E12）：组头主题与状态、元信息、分析原因或失效原因、缺口与成员行。
 * 已失效组默认收起，展开后说明原因并把原句置灰。
 */
export function RelatedEvidenceGroup({
  group,
  context,
  expanded,
  onToggle,
  onOpenSource,
}: {
  group: EvidenceGroupPreview;
  context: RelatedEvidenceContext;
  expanded: boolean;
  onToggle: () => void;
  onOpenSource: (member: EvidenceMemberPreview, lineNo?: number) => void;
}) {
  const { token } = theme.useToken();
  const [showAllMembers, setShowAllMembers] = useState(false);
  const isAnalysis = group.state.kind === "analysis";
  const isStale = group.state.kind === "status" && group.state.status === "stale";
  const topic = group.topic ?? "相关原句";
  const members = showAllMembers ? group.members : group.members.slice(0, MEMBER_LIMIT);
  const hiddenMemberCount = group.members.length - members.length;

  return (
    <div
      className="rounded-[8px] px-2.5 py-2"
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid={`evidence-group-${group.id}`}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left"
      >
        <span className="inline-flex shrink-0" style={{ color: token.colorTextQuaternary }}>
          {expanded ? <ChevronDown /> : <ChevronRight />}
        </span>
        <Tooltip title={topic} trigger={["hover", "focus"]}>
          <span className="min-w-0 flex-1 truncate font-medium" style={{ color: token.colorText }}>
            {topic}
          </span>
        </Tooltip>
        <span className="micro shrink-0">
          <GroupStateLabel group={group} />
        </span>
      </button>
      <div
        className="micro mt-1 flex flex-wrap items-center gap-2 pl-5 tabular-nums"
        style={{ color: token.colorTextSecondary }}
      >
        <span>原句 {group.members.length}</span>
        <span>{dateRangeLabel(group)}</span>
      </div>
      {group.state.kind === "analysis" ? (
        <Typography.Text type="secondary" className="micro mt-1 block pl-5">
          {group.state.reason}
        </Typography.Text>
      ) : null}
      {expanded ? (
        <div className="mt-2 space-y-1 pl-5">
          {isStale && group.state.kind === "status" ? (
            <div className="space-y-0.5" data-testid="evidence-stale-reason">
              <Typography.Text className="block" style={{ color: token.colorText }}>
                原文已变化，等待重新整理
              </Typography.Text>
              <Typography.Text type="secondary" className="micro block">
                原因：{group.state.staleReason}
              </Typography.Text>
            </div>
          ) : null}
          {!isAnalysis && group.gaps.length > 0 ? <GapBox gaps={group.gaps} /> : null}
          <ul
            className="m-0 list-none p-0"
            style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
          >
            {members.map((member) => (
              <RelatedEvidenceMemberRow
                key={member.seq}
                member={member}
                context={context}
                showRelations={!isAnalysis}
                muted={isStale}
                onOpenSource={onOpenSource}
              />
            ))}
          </ul>
          {hiddenMemberCount > 0 ? (
            <Button
              type="link"
              size="small"
              style={{ paddingInline: 0 }}
              onClick={() => setShowAllMembers(true)}
            >
              显示全部成员
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
