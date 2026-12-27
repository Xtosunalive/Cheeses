import { PiiBadge } from "@/components/shell/StatusBadge";
import { Button, Tooltip, Typography, theme } from "antd";
import { ArrowUpRight, ChevronDown, ChevronRight } from "lucide-react";
import type { SearchConceptDisplayNode } from "./search-workbench-helpers";

export interface SearchConceptCardProps {
  concept: SearchConceptDisplayNode;
  selected: boolean;
  expanded: boolean;
  onSelect: () => void;
  onToggleExpand: () => void;
  onOpenConcept: (conceptId: string) => void;
}

export function SearchConceptCard({
  concept,
  selected,
  expanded,
  onSelect,
  onToggleExpand,
  onOpenConcept,
}: SearchConceptCardProps) {
  const { token } = theme.useToken();

  return (
    <div
      className="rounded-[10px] p-4 transition-colors duration-150"
      style={{
        background: selected ? token.colorFillQuaternary : token.colorBgContainer,
        border: `1px solid ${selected ? token.colorBorder : token.colorBorderSecondary}`,
      }}
      data-testid={`search-concept-card-${concept.id}`}
    >
      <div className="flex items-start justify-between gap-3">
        <button
          type="button"
          onClick={() => {
            if (window.getSelection()?.toString()) return;
            onSelect();
          }}
          aria-pressed={selected}
          className="min-w-0 flex-1 cursor-pointer select-text border-0 bg-transparent p-0 text-left"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Typography.Text strong style={{ color: token.colorText }}>
              {concept.name}
            </Typography.Text>
            <span
              className="micro rounded px-1.5 py-0.5"
              style={{
                background: token.colorBgContainer,
                color: token.colorTextSecondary,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              {concept.domainName}
            </span>
            {concept.hasPii ? <PiiBadge /> : null}
          </div>
          <Typography.Paragraph
            className="m-0 mt-1.5"
            ellipsis={{ rows: 2 }}
            style={{ color: token.colorTextSecondary }}
          >
            {concept.summary}
          </Typography.Paragraph>
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {concept.children.length > 0 ? (
            <Tooltip
              title={expanded ? "收起关联子概念" : "展开关联子概念"}
              trigger={["hover", "focus"]}
            >
              <Button
                type="text"
                size="small"
                icon={expanded ? <ChevronDown /> : <ChevronRight />}
                aria-label={expanded ? "收起关联子概念" : "展开关联子概念"}
                onClick={onToggleExpand}
                data-testid={`search-concept-toggle-${concept.id}`}
              />
            </Tooltip>
          ) : null}
          <Tooltip title="在概念库中打开" trigger={["hover", "focus"]}>
            <Button
              type="text"
              size="small"
              icon={<ArrowUpRight />}
              aria-label={`在概念库中打开 ${concept.name}`}
              onClick={() => onOpenConcept(concept.id)}
              data-testid={`search-concept-open-${concept.id}`}
            />
          </Tooltip>
        </div>
      </div>

      {expanded && concept.children.length > 0 ? (
        <div
          className="mt-3 ml-2 space-y-2.5 pl-4"
          style={{ borderLeft: `1px solid ${token.colorBorderSecondary}` }}
          data-testid={`search-concept-tree-${concept.id}`}
        >
          {concept.children.map((child) => (
            <div key={child.id} className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <Typography.Text strong style={{ color: token.colorText }}>
                  {child.name}
                </Typography.Text>
                <span
                  className="micro rounded px-1.5 py-0.5"
                  style={{
                    background: token.colorBgContainer,
                    color: token.colorTextTertiary,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  {child.relationLabel}
                </span>
              </div>
              <div className="micro" style={{ color: token.colorTextSecondary }}>
                {child.summary}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
