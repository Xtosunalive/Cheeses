import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { SidePanelSection } from "@/components/shell/SidePanel";
import { toast } from "@/lib/toast";
import { Button, Spin, Typography } from "antd";
import { useState } from "react";
import { RelatedEvidenceGroup } from "./RelatedEvidenceGroup";
import { type RelatedEvidenceContext, isCurrentMember } from "./RelatedEvidenceMemberRow";
import {
  EVIDENCE_PREVIEW_GROUPS,
  type EvidenceGroupPreview,
  type EvidenceMemberPreview,
  type EvidencePreviewScenario,
  readEvidencePreviewScenario,
} from "./mock-related-evidence";

const GROUP_LIMIT = 3;

/** 契约 07 E4 排序名次：有效、待核对、待分析、「未分析，无 AI 授权」、无效、已失效。 */
function stateRank(group: EvidenceGroupPreview): number {
  if (group.state.kind === "status") {
    return { valid: 0, needs_review: 1, stale: 5 }[group.state.status];
  }
  return { 待分析: 2, "未分析，无 AI 授权": 3, 无效: 4 }[group.state.label];
}

function latestDate(group: EvidenceGroupPreview): string {
  return group.members.reduce((latest, member) => {
    const date = member.date ?? "";
    return date > latest ? date : latest;
  }, "");
}

function sortGroups(groups: EvidenceGroupPreview[]): EvidenceGroupPreview[] {
  return [...groups].sort(
    (left, right) =>
      stateRank(left) - stateRank(right) || latestDate(right).localeCompare(latestDate(left)),
  );
}

function isStale(group: EvidenceGroupPreview): boolean {
  return group.state.kind === "status" && group.state.status === "stale";
}

function initialExpanded(groups: EvidenceGroupPreview[]): Set<string> {
  const first = groups[0];
  return first && !isStale(first) ? new Set([first.id]) : new Set();
}

function EvidenceGroupList({
  groups,
  context,
  onOpenSource,
}: {
  groups: EvidenceGroupPreview[];
  context: RelatedEvidenceContext;
  onOpenSource: (member: EvidenceMemberPreview, lineNo?: number) => void;
}) {
  const [expandedIds, setExpandedIds] = useState(() => initialExpanded(groups));
  const [showAllGroups, setShowAllGroups] = useState(false);
  const shownGroups = showAllGroups ? groups : groups.slice(0, GROUP_LIMIT);

  const toggleGroup = (groupId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) {
        next.delete(groupId);
      } else {
        next.add(groupId);
      }
      return next;
    });
  };

  return (
    <div className="space-y-2">
      {shownGroups.map((group) => (
        <RelatedEvidenceGroup
          key={group.id}
          group={group}
          context={context}
          expanded={expandedIds.has(group.id)}
          onToggle={() => toggleGroup(group.id)}
          onOpenSource={onOpenSource}
        />
      ))}
      {groups.length > shownGroups.length ? (
        <Button
          type="link"
          size="small"
          style={{ paddingInline: 0 }}
          onClick={() => setShowAllGroups(true)}
        >
          显示全部
        </Button>
      ) : null}
    </div>
  );
}

/**
 * v3.7 相关证据区（契约 07 E1–E15，ADR-101 预览样稿）：A 处搜索原段预览右栏与 B 处
 * 数据源文档「引用」页签共用。样稿只读占位数据，场景由 `cheeses.preview.evidence` 切换。
 */
export function RelatedEvidenceSection({
  context,
  onOpenCurrentSource,
}: {
  context: RelatedEvidenceContext;
  /** 成员属于当前原段或当前文档时，沿用宿主已有的打开并定位动作。 */
  onOpenCurrentSource: (lineNo?: number) => void;
}) {
  const handleOpenSource = (member: EvidenceMemberPreview, lineNo?: number) => {
    if (isCurrentMember(member, context)) {
      onOpenCurrentSource(lineNo);
      return;
    }
    const target = lineNo === undefined ? "" : ` 第 ${lineNo} 行`;
    toast.info(`样稿未接后端，正式版在此打开「${member.documentTitle}」${target}`);
  };
  const [scenario, setScenario] = useState<EvidencePreviewScenario>(readEvidencePreviewScenario);
  const groups =
    scenario === "loading" || scenario === "error"
      ? []
      : sortGroups(EVIDENCE_PREVIEW_GROUPS[scenario]);

  return (
    <SidePanelSection
      title="相关证据"
      count={groups.length}
      variant="flush"
      testId={`related-evidence-${context}`}
    >
      {scenario === "loading" ? (
        <div className="flex justify-center py-4">
          <Spin size="small" />
        </div>
      ) : scenario === "error" ? (
        <QueryErrorState
          compact
          error={new Error("相关证据加载失败")}
          onRetry={() => setScenario("valid")}
          testId="related-evidence-error"
        />
      ) : groups.length === 0 ? (
        <Typography.Text type="secondary" className="block">
          暂无相关证据
        </Typography.Text>
      ) : (
        <EvidenceGroupList
          key={scenario}
          groups={groups}
          context={context}
          onOpenSource={handleOpenSource}
        />
      )}
    </SidePanelSection>
  );
}
