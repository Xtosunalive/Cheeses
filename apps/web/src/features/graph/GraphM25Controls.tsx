import type { GraphComponentsResponse } from "@cheeses/shared";
import { Button, Popover, Select, Tooltip, theme } from "antd";
import { Waypoints } from "lucide-react";
import { FarClusterHintsPanel } from "./FarClusterHintsPanel";

export interface GraphM25ControlsProps {
  /** 图谱独立连通分量只读清单（懒加载由宿主承担）。 */
  components: GraphComponentsResponse["components"];
  /** 当前选中的连通分量（null = 全部分量，零筛选像素级等效）。 */
  componentFilter: number | null;
  onComponentFilterChange: (componentId: number | null) => void;
  /** 当前选中的远簇提示对（画布同时高亮两端）。 */
  farPair: { left: string; right: string } | null;
  onSelectPair: (pair: { left: string; right: string }) => void;
}

/**
 * v3.1 M25 图谱工具区只读控件（自 GraphView 拆出守单文件 ≤ 400 行红线，AGENTS §3）：
 * 「连通分量」Select（分量大小裸数字展示，默认全部分量）+ 远簇弱连接提示气泡入口。
 * 零新增顶层导航；分量成员/远簇两端的高亮计算由宿主统一传给 GraphCanvas。
 */
export function GraphM25Controls({
  components,
  componentFilter,
  onComponentFilterChange,
  farPair,
  onSelectPair,
}: GraphM25ControlsProps) {
  const { token } = theme.useToken();

  return (
    <>
      {/* 独立连通分量只读高亮筛选（复用 cleanup-scanner 同源口径；默认全部分量零筛选） */}
      <div className="flex items-center gap-2">
        <span className="shrink-0 font-medium" style={{ color: token.colorTextTertiary }}>
          连通分量
        </span>
        <Select<number | "">
          size="middle"
          allowClear
          value={componentFilter ?? ""}
          onChange={(val) => onComponentFilterChange(val === "" ? null : (val as number))}
          className="w-[148px]"
          popupMatchSelectWidth={false}
          placeholder="全部分量"
          options={components.map((component) => ({
            value: component.component_id,
            label: `分量 ${component.component_id}（${component.size} 概念）`,
          }))}
          data-testid="graph-component-filter"
          data-selected-value={componentFilter ?? ""}
        />
      </div>

      {/* 远簇弱连接只读提示（气泡呈现，面板收口 FarClusterHintsPanel；零断言零写） */}
      <Popover
        trigger={["click"]}
        placement="bottomLeft"
        content={<FarClusterHintsPanel farPair={farPair} onSelectPair={onSelectPair} />}
      >
        <Tooltip title="远簇提示" trigger={["hover", "focus"]}>
          <Button
            type="text"
            size="small"
            aria-label="远簇弱连接提示"
            icon={<Waypoints aria-hidden="true" />}
            data-testid="graph-far-cluster-button"
          />
        </Tooltip>
      </Popover>
    </>
  );
}
