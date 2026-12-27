import {
  type ConceptCard,
  RELATION_TYPES,
  RELATION_TYPE_DISPLAY_NAMES,
  type RelationType,
} from "@cheeses/shared";
import { Button, Select, Tooltip, theme } from "antd";
import { Maximize2, ZoomIn, ZoomOut } from "lucide-react";
import { MAX_GRAPH_ZOOM, MIN_GRAPH_ZOOM } from "./graph-canvas-helpers";

export interface GraphFilterControlsProps {
  certifiedOptions: ConceptCard[];
  resolvedCenterId: string | null;
  relationType?: RelationType;
  onUpdateGraphRoute: (params: { centerId?: string; relationType?: RelationType }) => void;
  onSelectCenter: (centerId: string | undefined) => void;
  zoom?: number;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onZoomReset?: () => void;
}

/**
 * 图谱工具区筛选与缩放条（中心概念 + 关系类型 + 缩放/复位）：
 * 锁定单行紧凑布局与固定控件宽度，确保悬浮胶囊筛选栏不折行。
 */
export function GraphFilterControls({
  certifiedOptions,
  resolvedCenterId,
  relationType,
  onUpdateGraphRoute,
  onSelectCenter,
  zoom = 1,
  onZoomIn,
  onZoomOut,
  onZoomReset,
}: GraphFilterControlsProps) {
  const { token } = theme.useToken();

  return (
    <div className="flex flex-nowrap items-center gap-2 whitespace-nowrap">
      <div className="flex shrink-0 items-center gap-1.5">
        <span className="micro shrink-0 font-medium" style={{ color: token.colorTextTertiary }}>
          中心概念
        </span>
        <Select<string>
          size="small"
          showSearch
          optionFilterProp="searchText"
          value={resolvedCenterId ?? ""}
          onChange={(val) => {
            const nextId = val || undefined;
            onUpdateGraphRoute({ centerId: nextId, relationType });
            onSelectCenter(nextId);
          }}
          className="w-[168px] shrink-0"
          aria-label="中心概念"
          options={[
            {
              value: "",
              label: "全部概念（全局）",
              summary: "",
              searchText: "全部概念 全局",
            },
            ...certifiedOptions.map((item) => ({
              value: item.id,
              label: item.name,
              summary: item.summary,
              searchText: `${item.name} ${item.summary}`,
            })),
          ]}
          optionRender={(option) => (
            <div className="min-w-0 py-0.5">
              <div className="truncate font-medium" style={{ color: token.colorText }}>
                {option.data.label}
              </div>
              {option.data.summary ? (
                <div className="micro truncate" style={{ color: token.colorTextTertiary }}>
                  {option.data.summary}
                </div>
              ) : null}
            </div>
          )}
          data-testid="graph-center-select"
          data-selected-value={resolvedCenterId ?? ""}
        />
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <span className="micro shrink-0 font-medium" style={{ color: token.colorTextTertiary }}>
          关系类型
        </span>
        <Select<string>
          size="small"
          value={relationType ?? ""}
          onChange={(val) => {
            const nextRel = (val || undefined) as RelationType | undefined;
            onUpdateGraphRoute({
              centerId: resolvedCenterId ?? undefined,
              relationType: nextRel,
            });
          }}
          className="w-[116px] shrink-0"
          aria-label="关系类型"
          options={[
            { value: "", label: "全部" },
            ...RELATION_TYPES.map((typeKey) => ({
              value: typeKey,
              label: RELATION_TYPE_DISPLAY_NAMES[typeKey],
            })),
          ]}
          data-testid="graph-relation-filter"
        />
      </div>

      {onZoomIn && onZoomOut && onZoomReset ? (
        <div
          className="flex shrink-0 items-center gap-1 pl-2"
          style={{ borderLeft: `1px solid ${token.colorBorderSecondary}` }}
        >
          <Tooltip title="放大" trigger={["hover", "focus"]}>
            <Button
              size="small"
              type="text"
              icon={<ZoomIn aria-hidden="true" />}
              aria-label="放大"
              disabled={zoom >= MAX_GRAPH_ZOOM}
              onClick={onZoomIn}
              data-testid="graph-zoom-in"
            />
          </Tooltip>
          <Tooltip title="缩小" trigger={["hover", "focus"]}>
            <Button
              size="small"
              type="text"
              icon={<ZoomOut aria-hidden="true" />}
              aria-label="缩小"
              disabled={zoom <= MIN_GRAPH_ZOOM}
              onClick={onZoomOut}
              data-testid="graph-zoom-out"
            />
          </Tooltip>
          <Tooltip title="复位视图" trigger={["hover", "focus"]}>
            <Button
              size="small"
              type="text"
              icon={<Maximize2 aria-hidden="true" />}
              aria-label="复位视图"
              disabled={zoom === 1}
              onClick={onZoomReset}
              data-testid="graph-zoom-reset"
            />
          </Tooltip>
        </div>
      ) : null}
    </div>
  );
}
