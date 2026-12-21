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
import { type ReaderEvidenceGroup, readerViewOf } from "./related-evidence-reader";

const GROUP_LIMIT = 3;

/** 确认包 E4 排序名次：有效、待核对、待分析、「未分析，无 AI 授权」、无效、已失效。 */
function stateRank(group: ReaderEvidenceGroup["group"]): number {
  if (group.state.kind === "status") {
    return { valid: 0, needs_review: 1, stale: 5 }[group.state.status];
  }
  return { 待分析: 2, "未分析，无 AI 授权": 3, 无效: 4 }[group.state.label];
}

function latestDate(view: ReaderEvidenceGroup): string {
  return view.members.reduce((latest, member) => {
    const date = member.date ?? "";
    return date > latest ? date : latest;
  }, "");
}

/** 按当前读者重算各组，成员全部不可见的组不显示也不计数（确认包 E14），再按 E4 排序。 */
function readerGroups(groups: EvidenceGroupPreview[]): ReaderEvidenceGroup[] {
  return groups
    .map(readerViewOf)
    .filter((view) => view.members.length > 0)
    .sort(
      (left, right) =>
        stateRank(left.group) - stateRank(right.group) ||
        latestDate(right).localeCompare(latestDate(left)),
    );
}

function isStale(group: ReaderEvidenceGroup["group"]): boolean {
  return group.state.kind === "status" && group.state.status === "stale";
}

function initialExpanded(views: ReaderEvidenceGroup[]): Set<string> {
  const first = views[0];
  return first && !isStale(first.group) ? new Set([first.group.id]) : new Set();
}

function EvidenceGroupList({
  views,
  context,
  onOpenSource,
}: {
  views: ReaderEvidenceGroup[];
  context: RelatedEvidenceContext;
  onOpenSource: (member: EvidenceMemberPreview, lineNo?: number) => void;
}) {
  const [expandedIds, setExpandedIds] = useState(() => initialExpanded(views));
  const [showAllGroups, setShowAllGroups] = useState(false);
  const shownViews = showAllGroups ? views : views.slice(0, GROUP_LIMIT);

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
      {shownViews.map((view) => (
        <RelatedEvidenceGroup
          key={view.group.id}
          view={view}
          context={context}
          expanded={expandedIds.has(view.group.id)}
          onToggle={() => toggleGroup(view.group.id)}
          onOpenSource={onOpenSource}
        />
      ))}
      {views.length > shownViews.length ? (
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
 * v3.7 相关证据区（确认包 E1–E15，ADR-101 预览样稿）：A 处搜索原段预览右栏与 B 处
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
  const views =
    scenario === "loading" || scenario === "error"
      ? []
      : readerGroups(EVIDENCE_PREVIEW_GROUPS[scenario]);

  return (
    <SidePanelSection
      title={views.length > 0 ? `相关证据 ${views.length}` : "相关证据"}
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
      ) : views.length === 0 ? (
        <Typography.Text type="secondary" className="block">
          暂无相关证据
        </Typography.Text>
      ) : (
        <EvidenceGroupList
          key={scenario}
          views={views}
          context={context}
          onOpenSource={handleOpenSource}
        />
      )}
    </SidePanelSection>
  );
}
