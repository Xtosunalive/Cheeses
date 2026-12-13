import type { ConceptGroupBy } from "@cheeses/shared";
import { Button, Dropdown, Input, Select, Typography, theme } from "antd";
import { Check, ChevronDown, Search } from "lucide-react";
import { type FocusEvent, useState } from "react";
import type { ConceptOverviewGroupBy } from "./concept-overview-layout";

export interface ConceptFilterCapsuleProps {
  searchText: string;
  onSearchChange: (next: string) => void;
  /** 搜索框占位文案；缺省对齐 `GET /api/concepts?q=` 的完整匹配面。 */
  searchPlaceholder?: string;
  /** 以下四项缺省时不渲染对应控件（「待我处理」专属视图只保留搜索框，ADR-095）。 */
  tags?: ReadonlyArray<string>;
  selectedTag?: string;
  onTagChange?: (next: string) => void;
  groupBy?: ConceptOverviewGroupBy;
  onGroupByChange?: (next: ConceptOverviewGroupBy) => void;
  /** v3.5 M32：具体知识域内隐藏恒为单组的「按知识域」视角。 */
  inDomain?: boolean;
}

/** v3.1 M25：新增「按概念类型 / 按生命周期」两个前端本地分组维度（不传 server group_by）。 */
const GROUP_BY_OPTIONS: ReadonlyArray<{ label: string; value: ConceptOverviewGroupBy }> = [
  { label: "按知识域", value: "domain" },
  { label: "按目录", value: "dir" },
  { label: "按文件", value: "file" },
  { label: "按概念类型", value: "type" },
  { label: "按生命周期", value: "lifecycle" },
];

/** v3.5 M32（ADR-110 ②）：域内可选视角，默认视角「按概念类型」置首。 */
const DOMAIN_GROUP_BY_OPTIONS: ReadonlyArray<{ label: string; value: ConceptOverviewGroupBy }> = [
  { label: "按概念类型", value: "type" },
  { label: "按目录", value: "dir" },
  { label: "按文件", value: "file" },
  { label: "按生命周期", value: "lifecycle" },
];

/**
 * 吸顶胶囊控制舱（v1.2 ADR-068 ③ / 契约 07 §三.8）：搜索 + 标签 Select + 分组视角
 * Dropdown 融合为一条胶囊（表头常驻视口顶部，等效吸顶）。
 * 聚焦态 colorPrimary 描边 + controlOutline 淡底光晕（token 承担）；搜索 placeholder
 * 对齐 `GET /api/concepts?q=` 实际匹配面；视角下拉当前项带 ✓，选完即查。
 * v3.5 M32：触发器前加「分组」字样区分于排序控件；默认值随作用域变化，故不再标「（默认）」；
 * 「新建概念」主按钮与「治理」下拉改由列表层排在工具条右端（主操作居右，ADR-066），
 * 胶囊自身撑满该行余宽（治理入口收起后不再留空档，搜索框宽度随窗口自适应）。
 */
export function ConceptFilterCapsule({
  searchText,
  onSearchChange,
  searchPlaceholder = "搜索名称、别名、简介、要点、标签或摘录",
  tags,
  selectedTag,
  onTagChange,
  groupBy,
  onGroupByChange,
  inDomain = false,
}: ConceptFilterCapsuleProps) {
  const { token } = theme.useToken();
  const [capsuleFocused, setCapsuleFocused] = useState(false);
  const showTagFilter = onTagChange !== undefined;
  const showGroupSwitcher = onGroupByChange !== undefined && groupBy !== undefined;

  // 缺省不渲染视角下拉；渲染时以安全值参与比较，避免把 undefined 传给菜单
  const activeGroupBy: ConceptOverviewGroupBy = groupBy ?? "domain";
  const groupByOptions = inDomain ? DOMAIN_GROUP_BY_OPTIONS : GROUP_BY_OPTIONS;
  const currentGroupByLabel =
    groupByOptions.find((option) => option.value === activeGroupBy)?.label ?? activeGroupBy;

  const handleCapsuleBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setCapsuleFocused(false);
    }
  };

  return (
    // flex-1：作为工具条行内的弹性单元撑满余宽（搜索框随窗口自适应），窄窗折行时独占一行
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2.5">
      <div
        className="cheeses-capsule-bar flex min-w-[320px] flex-1 items-center gap-1 rounded-full py-1 pl-4 pr-1.5"
        style={{
          background: token.colorBgContainer,
          border: `1px solid ${capsuleFocused ? token.colorPrimary : token.colorBorder}`,
          boxShadow: capsuleFocused
            ? `0 0 0 ${token.controlOutlineWidth}px ${token.controlOutline}`
            : token.boxShadowTertiary,
          transition: "border-color 0.2s ease, box-shadow 0.2s ease",
        }}
        onFocusCapture={() => setCapsuleFocused(true)}
        onBlurCapture={handleCapsuleBlur}
        data-testid="concept-filter-capsule"
      >
        <Input
          variant="borderless"
          value={searchText}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder={searchPlaceholder}
          prefix={<Search style={{ color: token.colorTextTertiary }} aria-hidden="true" />}
          allowClear
          aria-label="搜索概念"
          className="min-w-0 flex-1"
          style={{ outline: "none", boxShadow: "none" }}
          data-testid="concept-search-input"
        />
        {showTagFilter ? (
          <>
            <span
              aria-hidden="true"
              className="h-5 w-px shrink-0"
              style={{ background: token.colorBorderSecondary }}
            />
            <Select<string>
              variant="borderless"
              value={selectedTag ?? ""}
              onChange={(val) => onTagChange?.(val ?? "")}
              className="w-[140px] shrink-0"
              placeholder="全部标签"
              popupMatchSelectWidth={false}
              options={[
                { value: "", label: "全部标签" },
                ...(tags ?? []).map((tag) => ({ value: tag, label: tag })),
              ]}
              aria-label="按标签筛选"
              data-testid="concept-tag-filter"
            />
          </>
        ) : null}
        {showGroupSwitcher ? (
          <>
            <span
              aria-hidden="true"
              className="h-5 w-px shrink-0"
              style={{ background: token.colorBorderSecondary }}
            />
            <Typography.Text type="secondary" className="micro shrink-0">
              分组
            </Typography.Text>
            <Dropdown
              trigger={["click"]}
              menu={{
                items: groupByOptions.map((option) => ({
                  key: option.value,
                  label: (
                    <span className="flex items-center justify-between gap-3">
                      <span>{option.label}</span>
                      {activeGroupBy === option.value ? (
                        <Check aria-hidden="true" />
                      ) : (
                        <span aria-hidden="true" className="inline-block w-3.5" />
                      )}
                    </span>
                  ),
                })),
                selectedKeys: [activeGroupBy],
                onClick: ({ key }) => onGroupByChange?.(key as ConceptOverviewGroupBy),
              }}
            >
              <Button
                type="text"
                size="small"
                icon={<ChevronDown aria-hidden="true" />}
                iconPlacement="end"
                aria-label="分组视角"
                data-testid="concept-group-switcher"
              >
                {currentGroupByLabel}
              </Button>
            </Dropdown>
          </>
        ) : null}
      </div>
    </div>
  );
}
