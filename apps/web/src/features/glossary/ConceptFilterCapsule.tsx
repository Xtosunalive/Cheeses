import type { ConceptGroupBy } from "@cheeses/shared";
import { Button, Dropdown, Input, Select, Tooltip, theme } from "antd";
import { Check, ChevronDown, Plus, Search } from "lucide-react";
import { type FocusEvent, useState } from "react";

export interface ConceptFilterCapsuleProps {
  searchText: string;
  onSearchChange: (next: string) => void;
  tags: ReadonlyArray<string>;
  selectedTag: string;
  onTagChange: (next: string) => void;
  groupBy: ConceptGroupBy;
  onGroupByChange: (next: ConceptGroupBy) => void;
  onCreateConcept: () => void;
}

const GROUP_BY_OPTIONS: ReadonlyArray<{ label: string; value: ConceptGroupBy }> = [
  { label: "按知识域（默认）", value: "domain" },
  { label: "按目录", value: "dir" },
  { label: "按文件", value: "file" },
];

/**
 * 吸顶胶囊控制舱（v1.2 ADR-068 ③ / 契约 07 §三.8）：搜索 + 标签 Select + 分组视角
 * Dropdown 融合为一条胶囊（表头常驻视口顶部，等效吸顶），右侧「新建概念」按钮不动。
 * 聚焦态 colorPrimary 描边 + controlOutline 淡底光晕（token 承担）；搜索 placeholder
 * 对齐 `GET /api/concepts?q=` 实际匹配面；视角下拉当前项带 ✓，选完即查。
 */
export function ConceptFilterCapsule({
  searchText,
  onSearchChange,
  tags,
  selectedTag,
  onTagChange,
  groupBy,
  onGroupByChange,
  onCreateConcept,
}: ConceptFilterCapsuleProps) {
  const { token } = theme.useToken();
  const [capsuleFocused, setCapsuleFocused] = useState(false);

  const currentGroupByLabel =
    GROUP_BY_OPTIONS.find((option) => option.value === groupBy)?.label ?? groupBy;

  const handleCapsuleBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setCapsuleFocused(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2.5">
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
          placeholder="搜索名称、别名、简介、要点、标签或摘录"
          prefix={<Search style={{ color: token.colorTextTertiary }} aria-hidden="true" />}
          allowClear
          aria-label="搜索概念"
          className="min-w-0 flex-1"
          style={{ outline: "none", boxShadow: "none" }}
          data-testid="concept-search-input"
        />
        <span
          aria-hidden="true"
          className="h-5 w-px shrink-0"
          style={{ background: token.colorBorderSecondary }}
        />
        <Select<string>
          variant="borderless"
          value={selectedTag}
          onChange={(val) => onTagChange(val ?? "")}
          className="w-[140px] shrink-0"
          placeholder="全部标签"
          popupMatchSelectWidth={false}
          options={[
            { value: "", label: "全部标签" },
            ...tags.map((tag) => ({ value: tag, label: tag })),
          ]}
          aria-label="按标签筛选"
          data-testid="concept-tag-filter"
        />
        <span
          aria-hidden="true"
          className="h-5 w-px shrink-0"
          style={{ background: token.colorBorderSecondary }}
        />
        <Dropdown
          trigger={["click"]}
          menu={{
            items: GROUP_BY_OPTIONS.map((option) => ({
              key: option.value,
              label: (
                <span className="flex items-center justify-between gap-3">
                  <span>{option.label}</span>
                  {groupBy === option.value ? (
                    <Check aria-hidden="true" />
                  ) : (
                    <span aria-hidden="true" className="inline-block w-3.5" />
                  )}
                </span>
              ),
            })),
            selectedKeys: [groupBy],
            onClick: ({ key }) => onGroupByChange(key as ConceptGroupBy),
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
      </div>

      <Tooltip title="新建概念" trigger={["hover", "focus"]}>
        <Button
          type="primary"
          aria-label="新建概念"
          icon={<Plus />}
          onClick={onCreateConcept}
          data-testid="btn-create-concept"
        />
      </Tooltip>
    </div>
  );
}
