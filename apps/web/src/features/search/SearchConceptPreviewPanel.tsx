import {
  DetailSectionLabel,
  KeyPointsList,
  PropertyList,
} from "@/components/shell/DetailPrimitives";
import { SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { PiiBadge } from "@/components/shell/StatusBadge";
import { formatLocalDate } from "@/lib/format-time";
import type { ConceptDetailResponse } from "@cheeses/shared";
import { Button, Spin, Tooltip, Typography, theme } from "antd";
import { ArrowUpRight, X } from "lucide-react";
import { useMemo } from "react";
import type { SearchConceptDisplayNode } from "./search-workbench-helpers";

export interface SearchConceptPreviewPanelProps {
  concept: SearchConceptDisplayNode | null;
  detail: ConceptDetailResponse | null;
  conceptTypeLabelByKey?: ReadonlyMap<string, string>;
  loading?: boolean;
  hasAnyConcepts?: boolean;
  hasAnyPassages?: boolean;
  onClose?: () => void;
  onOpenConcept: (conceptId: string) => void;
}

export function SearchConceptPreviewPanel({
  concept,
  detail,
  conceptTypeLabelByKey,
  loading = false,
  hasAnyConcepts = true,
  hasAnyPassages = true,
  onClose,
  onOpenConcept,
}: SearchConceptPreviewPanelProps) {
  const { token } = theme.useToken();
  const displayProperties = useMemo(() => {
    const aliases = detail?.concept.aliases ?? concept?.aliases ?? [];
    const typeKey = detail?.concept.type;
    const typeLabel = typeKey ? (conceptTypeLabelByKey?.get(typeKey) ?? typeKey) : undefined;
    return {
      ...(aliases.length > 0 ? { 别名: aliases.join("、") } : {}),
      ...(typeLabel ? { 概念类型: typeLabel } : {}),
      ...(detail?.concept.properties ?? {}),
    };
  }, [concept, detail, conceptTypeLabelByKey]);

  if (!concept) {
    const emptyHint =
      hasAnyConcepts && hasAnyPassages
        ? "选择左侧任意概念或原段查看只读详情。"
        : hasAnyConcepts
          ? "选择左侧任意概念查看只读摘要与核心要点。"
          : hasAnyPassages
            ? "选择左侧任意原段查看上下文与后续记录。"
            : "没有匹配的概念或原段";
    return (
      <SidePanel title="预览" ariaLabel="搜索结果预览">
        <SidePanelSection>
          <Typography.Text style={{ color: token.colorTextTertiary }}>{emptyHint}</Typography.Text>
        </SidePanelSection>
      </SidePanel>
    );
  }

  const keyPoints = detail?.concept.key_points ?? [];
  const summary = detail?.concept.summary || concept.summary;
  const domainName = concept.domainName;
  const hasPii = detail?.pii_tagged ?? concept.hasPii;

  return (
    <SidePanel ariaLabel="概念聚合预览">
      <div
        className="flex items-start justify-between gap-2 pb-2.5"
        style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Typography.Title level={5} className="m-0" style={{ color: token.colorText }}>
              {concept.name}
            </Typography.Title>
            {hasPii ? <PiiBadge /> : null}
          </div>
          <div className="micro" style={{ color: token.colorTextTertiary }}>
            {domainName}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Tooltip title="在概念库中打开" trigger={["hover", "focus"]}>
            <Button
              type="text"
              size="small"
              icon={<ArrowUpRight />}
              aria-label={`在概念库中打开 ${concept.name}`}
              onClick={() => onOpenConcept(concept.id)}
              data-testid="preview-open-concept"
            />
          </Tooltip>
          {onClose ? (
            <Tooltip title="关闭预览" trigger={["hover", "focus"]}>
              <Button
                type="text"
                size="small"
                icon={<X />}
                aria-label="关闭预览"
                onClick={onClose}
                data-testid="search-preview-close"
              />
            </Tooltip>
          ) : null}
        </div>
      </div>

      {loading ? (
        <div className="flex justify-center py-6">
          <Spin size="small" />
        </div>
      ) : null}

      <SidePanelSection title="简介" variant="flush">
        <Typography.Paragraph className="m-0" style={{ color: token.colorTextSecondary }}>
          {summary || "暂无简介"}
        </Typography.Paragraph>
      </SidePanelSection>

      <SidePanelSection title="要点" count={keyPoints.length} variant="flush">
        <KeyPointsList keyPoints={keyPoints} />
      </SidePanelSection>

      <SidePanelSection title="属性" variant="flush">
        <PropertyList properties={displayProperties} />
      </SidePanelSection>

      {detail ? (
        <SidePanelSection variant="flush">
          <div className="space-y-1.5">
            <DetailSectionLabel label="关联统计" />
            <div
              className="micro flex items-center justify-between"
              style={{ color: token.colorTextSecondary }}
            >
              <span>已关联出处</span>
              <span className="tabular-nums font-medium" style={{ color: token.colorText }}>
                {detail.evidence.length}
              </span>
            </div>
            <div
              className="micro flex items-center justify-between"
              style={{ color: token.colorTextSecondary }}
            >
              <span>知识图谱边</span>
              <span className="tabular-nums font-medium" style={{ color: token.colorText }}>
                {detail.relations.length}
              </span>
            </div>
            {detail.updated_at ? (
              <div
                className="micro flex items-center justify-between"
                style={{ color: token.colorTextSecondary }}
              >
                <span>最近更新</span>
                <span className="tabular-nums font-medium" style={{ color: token.colorText }}>
                  {formatLocalDate(detail.updated_at)}
                </span>
              </div>
            ) : null}
          </div>
        </SidePanelSection>
      ) : null}
    </SidePanel>
  );
}
