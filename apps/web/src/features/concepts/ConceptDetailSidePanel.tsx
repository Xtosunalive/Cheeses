import { ObsidianFileActions, SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { ConceptStatusBadge } from "@/components/shell/StatusBadge";
import { ApartmentOutlined } from "@ant-design/icons";
import type { ConceptDetailResponse } from "@cheeses/shared";
import { Button, Tag, theme } from "antd";
import type { ReactNode } from "react";

export interface ConceptDetailSidePanelProps {
  data: ConceptDetailResponse;
  libraryName: string;
  onOpenInGraph: (conceptId: string) => void;
  /** Extra sections appended under the status block (e.g. quick tag editing). */
  children?: ReactNode;
}

/** Right-hand SidePanel of the concept detail page: one independent rounded frame per box. */
export function ConceptDetailSidePanel({
  data,
  libraryName,
  onOpenInGraph,
  children,
}: ConceptDetailSidePanelProps) {
  const { token } = theme.useToken();
  const isInvalid = data.concept.format_status === "invalid";

  return (
    <SidePanel title="状态与信息">
      <SidePanelSection title="当前状态">
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <ConceptStatusBadge
              certification={data.concept.certification}
              formatStatus={data.concept.format_status}
              testId="detail-status-badge"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {!isInvalid ? (
              <Button
                size="small"
                icon={<ApartmentOutlined />}
                onClick={() => onOpenInGraph(data.concept.id)}
                data-testid="btn-open-in-graph"
              >
                图谱
              </Button>
            ) : null}
            <ObsidianFileActions libraryName={libraryName} relativePath={data.concept.note_path} />
          </div>
        </div>
      </SidePanelSection>

      <SidePanelSection title="标签">
        <div className="flex flex-wrap items-center gap-1.5">
          {data.concept.tags.length === 0 ? (
            <span className="t-12" style={{ color: token.colorTextTertiary }}>
              暂无
            </span>
          ) : (
            data.concept.tags.map((tag) => (
              <Tag key={tag} style={{ marginInlineEnd: 0 }}>
                {tag}
              </Tag>
            ))
          )}
        </div>
      </SidePanelSection>

      {children}
    </SidePanel>
  );
}
