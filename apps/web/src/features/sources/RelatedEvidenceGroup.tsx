import { EvidenceGroupStatusBadge } from "@/components/shell/StatusBadge";
import { Button, Tooltip, Typography, theme } from "antd";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import { type RelatedEvidenceContext, RelatedEvidenceMemberRow } from "./RelatedEvidenceMemberRow";
import type { EvidenceMemberPreview } from "./mock-related-evidence";
import type { ReaderEvidenceGroup } from "./related-evidence-reader";

const MEMBER_LIMIT = 5;
const GAP_LIMIT = 3;
const MODEL_SOURCE_TIP = "由内置 AI 提出，程序已核对原句、顺序与权限";

function dateRangeLabel(members: EvidenceMemberPreview[]): string {
  const dates = members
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

function GroupStateLabel({ view }: { view: ReaderEvidenceGroup }) {
  const { token } = theme.useToken();
  const { state } = view.group;
  if (state.kind === "status") {
    return <EvidenceGroupStatusBadge status={state.status} />;
  }
  return <span style={{ color: token.colorTextSecondary }}>{state.label}</span>;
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
 * 一组相关证据（确认包 E5–E12、E14）：组头主题、模型来源标记与状态，元信息、分析原因
 * 或失效原因、缺口与成员行。全部内容按当前读者重算，已失效组默认收起。
 */
export function RelatedEvidenceGroup({
  view,
  context,
  expanded,
  onToggle,
  onOpenSource,
}: {
  view: ReaderEvidenceGroup;
  context: RelatedEvidenceContext;
  expanded: boolean;
  onToggle: () => void;
  onOpenSource: (member: EvidenceMemberPreview, lineNo?: number) => void;
}) {
  const { token } = theme.useToken();
  const [showAllMembers, setShowAllMembers] = useState(false);
  const { group, topic, numberOf } = view;
  const { state } = group;
  const isAnalysis = state.kind === "analysis";
  const isStale = state.kind === "status" && state.status === "stale";
  const members = showAllMembers ? view.members : view.members.slice(0, MEMBER_LIMIT);

  return (
    <div
      className="rounded-[8px] px-2.5 py-2"
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid={`evidence-group-${group.id}`}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left"
        >
          <span className="inline-flex shrink-0" style={{ color: token.colorTextQuaternary }}>
            {expanded ? <ChevronDown /> : <ChevronRight />}
          </span>
          <Tooltip title={topic} trigger={["hover", "focus"]}>
            <span
              className="min-w-0 flex-1 truncate font-medium"
              style={{ color: token.colorText }}
            >
              {topic}
            </span>
          </Tooltip>
        </button>
        {view.fromModel ? (
          <Tooltip title={MODEL_SOURCE_TIP}>
            <span
              className="micro shrink-0"
              style={{ color: token.colorTextTertiary }}
              aria-label={MODEL_SOURCE_TIP}
              data-testid="evidence-model-source"
            >
              AI 整理
            </span>
          </Tooltip>
        ) : null}
        <span className="micro shrink-0">
          <GroupStateLabel view={view} />
        </span>
      </div>
      <div
        className="micro mt-1 flex flex-wrap items-center gap-2 pl-5 tabular-nums"
        style={{ color: token.colorTextSecondary }}
      >
        <span>原句 {view.members.length}</span>
        <span>{dateRangeLabel(view.members)}</span>
      </div>
      {state.kind === "analysis" ? (
        <Typography.Text type="secondary" className="micro mt-1 block pl-5">
          {state.reason}
        </Typography.Text>
      ) : null}
      {expanded ? (
        <div className="mt-2 space-y-1 pl-5">
          {isStale ? (
            <div className="space-y-0.5" data-testid="evidence-stale-reason">
              <Typography.Text className="block" style={{ color: token.colorText }}>
                {state.staleReason ? "原文已变化，等待重新整理" : "仅显示可见原句"}
              </Typography.Text>
              {state.staleReason ? (
                <Typography.Text type="secondary" className="micro block">
                  原因：{state.staleReason}
                </Typography.Text>
              ) : null}
            </div>
          ) : null}
          {!isAnalysis && view.gaps.length > 0 ? <GapBox gaps={view.gaps} /> : null}
          <ul
            className="m-0 list-none p-0"
            style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
          >
            {members.map((member) => (
              <RelatedEvidenceMemberRow
                key={member.seq}
                member={member}
                number={numberOf.get(member.seq) ?? member.seq}
                numberOf={numberOf}
                context={context}
                showRelations={!isAnalysis}
                muted={isStale}
                onOpenSource={onOpenSource}
              />
            ))}
          </ul>
          {view.members.length > members.length ? (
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
