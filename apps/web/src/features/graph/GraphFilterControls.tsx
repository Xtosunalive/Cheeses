import {
  type ConceptCard,
  RELATION_TYPES,
  RELATION_TYPE_DISPLAY_NAMES,
  type RelationType,
} from "@cheeses/shared";
import { Select, theme } from "antd";

export interface GraphFilterControlsProps {
  certifiedOptions: ConceptCard[];
  resolvedCenterId: string | null;
  relationType?: RelationType;
  onUpdateGraphRoute: (params: { centerId?: string; relationType?: RelationType }) => void;
  onSelectCenter: (centerId: string | undefined) => void;
}

/**
 * 图谱工具区基础筛选（中心概念 + 关系类型，自 GraphView 拆出守单文件 ≤ 400 行红线）：
 * 与 GraphM25Controls（连通分量 / 远簇提示）并列于同一玻璃化工具条（契约 07 §三.10）。
 */
export function GraphFilterControls({
  certifiedOptions,
  resolvedCenterId,
  relationType,
  onUpdateGraphRoute,
  onSelectCenter,
}: GraphFilterControlsProps) {
  const { token } = theme.useToken();

  return (
    <>
      <div className="flex items-center gap-2">
        <span className="shrink-0 font-medium" style={{ color: token.colorTextTertiary }}>
          中心概念
        </span>
        <Select<string>
          size="middle"
          showSearch
          optionFilterProp="searchText"
          value={resolvedCenterId ?? ""}
          onChange={(val) => {
            const nextId = val || undefined;
            onUpdateGraphRoute({ centerId: nextId, relationType });
            onSelectCenter(nextId);
          }}
          className="w-[196px]"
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
                <div className="truncate" style={{ color: token.colorTextTertiary }}>
                  {option.data.summary}
                </div>
              ) : null}
            </div>
          )}
          data-testid="graph-center-select"
          data-selected-value={resolvedCenterId ?? ""}
        />
      </div>

      <div className="flex items-center gap-2">
        <span className="shrink-0 font-medium" style={{ color: token.colorTextTertiary }}>
          关系类型
        </span>
        <Select<string>
          size="middle"
          value={relationType ?? ""}
          onChange={(val) => {
            const nextRel = (val || undefined) as RelationType | undefined;
            onUpdateGraphRoute({
              centerId: resolvedCenterId ?? undefined,
              relationType: nextRel,
            });
          }}
          className="w-[144px]"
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
    </>
  );
}
