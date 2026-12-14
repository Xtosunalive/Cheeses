import {
  DetailSectionLabel,
  KeyPointsList,
  PropertyList,
} from "@/components/shell/DetailPrimitives";
import { SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { PiiBadge } from "@/components/shell/StatusBadge";
import { Button, Tooltip, Typography, theme } from "antd";
import { ArrowUpRight } from "lucide-react";
import { useMemo } from "react";
import type { MockSearchConceptNode } from "./mock-search-data";

export interface SearchConceptPreviewPanelProps {
  concept: MockSearchConceptNode | null;
  onOpenConcept: (conceptId: string) => void;
}

export function SearchConceptPreviewPanel({
  concept,
  onOpenConcept,
}: SearchConceptPreviewPanelProps) {
  const { token } = theme.useToken();
  const displayProperties = useMemo(
    () => ({
      ...(concept && concept.aliases.length > 0 ? { 别名: concept.aliases.join("、") } : {}),
      ...(concept?.properties ?? {}),
    }),
    [concept],
  );

  if (!concept) {
    return (
      <SidePanel title="概念聚合预览" ariaLabel="概念聚合预览">
        <SidePanelSection>
          <Typography.Text style={{ color: token.colorTextTertiary }}>
            选择左侧任意概念条目查看只读摘要与核心要点。
          </Typography.Text>
        </SidePanelSection>
      </SidePanel>
    );
  }

  return (
    <SidePanel ariaLabel="概念聚合预览">
      <div className="flex items-start justify-between gap-2 px-1 pb-1">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Typography.Title level={5} className="m-0" style={{ color: token.colorText }}>
              {concept.name}
            </Typography.Title>
            {concept.hasPii ? <PiiBadge /> : null}
          </div>
          <div className="micro" style={{ color: token.colorTextTertiary }}>
            {concept.domainName}
          </div>
        </div>
        <Tooltip title="在概念库中打开">
          <Button
            type="text"
            size="small"
            icon={<ArrowUpRight />}
            aria-label={`在概念库中打开 ${concept.name}`}
            onClick={() => onOpenConcept(concept.id)}
            data-testid="preview-open-concept"
          />
        </Tooltip>
      </div>

      <SidePanelSection title="简介">
        <Typography.Paragraph className="m-0" style={{ color: token.colorTextSecondary }}>
          {concept.summary}
        </Typography.Paragraph>
      </SidePanelSection>

      <SidePanelSection title="要点" count={concept.keyPoints.length}>
        <KeyPointsList keyPoints={concept.keyPoints} />
      </SidePanelSection>

      <SidePanelSection title="属性">
        <PropertyList properties={displayProperties} />
      </SidePanelSection>

      <SidePanelSection>
        <div className="space-y-1.5">
          <DetailSectionLabel label="关联统计" />
          <div
            className="micro flex items-center justify-between"
            style={{ color: token.colorTextSecondary }}
          >
            <span>已关联原段</span>
            <span className="tabular-nums font-medium" style={{ color: token.colorText }}>
              {concept.evidenceCount}
            </span>
          </div>
          <div
            className="micro flex items-center justify-between"
            style={{ color: token.colorTextSecondary }}
          >
            <span>知识图谱边</span>
            <span className="tabular-nums font-medium" style={{ color: token.colorText }}>
              {concept.relationCount}
            </span>
          </div>
          <div
            className="micro flex items-center justify-between"
            style={{ color: token.colorTextSecondary }}
          >
            <span>最近更新</span>
            <span className="tabular-nums" style={{ color: token.colorTextTertiary }}>
              {concept.updatedAt}
            </span>
          </div>
        </div>
      </SidePanelSection>
    </SidePanel>
  );
}
