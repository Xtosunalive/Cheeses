import type { GraphComponentsResponse } from "@cheeses/shared";
import { Button, Popover, Select, Tooltip, Typography, theme } from "antd";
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
  /** 远簇提示条数（裸数字随标签展示；缺省/0 只显标签）。 */
  farHintCount?: number;
}

/**
 * v3.1 M25 图谱工具区只读控件（返工轮 2 样稿：白话「概念群组」+ 选中组规模裸数字 +
 * 远簇提示带计数文字入口——Obsidian 孤儿笔记同型「命名清单 + 图内定位」，替代纯图标）。
 * 零新增顶层导航；分量成员/远簇两端的高亮计算由宿主统一传给 GraphCanvas。
 */
export function GraphM25Controls({
  components,
  componentFilter,
  onComponentFilterChange,
  farPair,
  onSelectPair,
  farHintCount,
}: GraphM25ControlsProps) {
  const { token } = theme.useToken();
  const selectedSize = components.find((c) => c.component_id === componentFilter)?.size;

  return (
    <>
      {/* 独立概念群组只读高亮筛选（复用 cleanup-scanner 同源口径；默认全部群组零筛选） */}
      <div className="flex items-center gap-2">
        <span className="shrink-0 font-medium" style={{ color: token.colorTextTertiary }}>
          概念群组
        </span>
        <Select<number | "">
          size="middle"
          allowClear
          value={componentFilter ?? ""}
          onChange={(val) => onComponentFilterChange(val === "" ? null : (val as number))}
          className="w-[132px]"
          popupMatchSelectWidth={false}
          placeholder="全部群组"
          options={components.map((component) => ({
            value: component.component_id,
            label: `群组 ${component.component_id}`,
          }))}
          data-testid="graph-component-filter"
          data-selected-value={componentFilter ?? ""}
        />
        {selectedSize !== undefined ? (
          <Typography.Text type="secondary" className="tabular-nums">
            概念 {selectedSize}
          </Typography.Text>
        ) : null}
      </div>

      {/* 远簇弱连接只读提示（气泡呈现，面板收口 FarClusterHintsPanel；零断言零写） */}
      <Popover
        trigger={["click"]}
        placement="bottomLeft"
        content={<FarClusterHintsPanel farPair={farPair} onSelectPair={onSelectPair} />}
      >
        <Tooltip title="远簇弱连接提示" trigger={["hover", "focus"]}>
          <Button size="small" data-testid="graph-far-cluster-button">
            远簇提示
            {typeof farHintCount === "number" && farHintCount > 0 ? (
              <Typography.Text type="secondary" className="tabular-nums">
                {farHintCount}
              </Typography.Text>
            ) : null}
          </Button>
        </Tooltip>
      </Popover>
    </>
  );
}
