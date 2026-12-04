import { ObsidianFileActions, SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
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
    // D-05: status is stated once in the page header; the panel keeps only the semantic
    // "当前状态" section (no visual panel title, no duplicate badge), named for AT.
    <SidePanel ariaLabel="状态与信息">
      <SidePanelSection title="当前状态">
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
      </SidePanelSection>

      <SidePanelSection title="标签">
        <div className="flex flex-wrap items-center gap-1.5">
          {data.concept.tags.length === 0 ? (
            <span style={{ color: token.colorTextTertiary }}>暂无</span>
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
