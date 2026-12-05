import { ObsidianFileActions, SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import type { ConceptDetailResponse } from "@cheeses/shared";
import { Button, Tag, theme } from "antd";
import { Plus } from "lucide-react";
import type { ReactNode } from "react";
import { PropertyList } from "./ConceptDetailReadSections";

export interface ConceptDetailSidePanelProps {
  data: ConceptDetailResponse;
  libraryName: string;
  onOpenInGraph: (conceptId: string) => void;
  /** 「+ 添加属性」空态触发器 → 进入编辑态（ADR-075 检查器空态一行灰字触发）。 */
  onAddProperty?: () => void;
  /** Extra sections appended under the status block (e.g. quick tag editing). */
  children?: ReactNode;
}

/** Right-hand inspector of the concept detail page (ADR-075): actions / tags / properties. */
export function ConceptDetailSidePanel({
  data,
  libraryName,
  onOpenInGraph,
  onAddProperty,
  children,
}: ConceptDetailSidePanelProps) {
  const { token } = theme.useToken();
  const isInvalid = data.concept.format_status === "invalid";
  const hasProperties = Object.keys(data.concept.properties).length > 0;

  return (
    // D-05: status is stated once in the page header; this panel holds actions, tags and properties.
    <SidePanel ariaLabel="操作与标签">
      <SidePanelSection>
        <div className="flex flex-wrap items-center gap-1.5">
          {!isInvalid ? (
            <Button
              size="small"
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

      <SidePanelSection title="自由属性">
        {hasProperties ? (
          <PropertyList properties={data.concept.properties} />
        ) : onAddProperty && !isInvalid ? (
          <Button
            type="text"
            size="small"
            className="px-0!"
            icon={<Plus />}
            onClick={onAddProperty}
            aria-label="添加属性"
            data-testid="btn-add-property-empty"
          >
            添加属性
          </Button>
        ) : (
          <span style={{ color: token.colorTextTertiary }}>暂无</span>
        )}
      </SidePanelSection>

      {children}
    </SidePanel>
  );
}
