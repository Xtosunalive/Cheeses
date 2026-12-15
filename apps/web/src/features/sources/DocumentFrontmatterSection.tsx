import { SidePanelSection } from "@/components/shell/SidePanel";
import { Button, Tag, Typography, theme } from "antd";
import { ChevronUp, FileCode2 } from "lucide-react";
import { useMemo } from "react";
import { type FrontmatterEntry, parseFrontmatterPreview } from "./frontmatter-preview";

export interface DocumentFrontmatterSectionProps {
  contentMarkdown: string;
}

function renderEntryValue(entry: FrontmatterEntry, borderColor: string) {
  if (entry.kind === "list") {
    if (entry.items.length === 0) {
      return <Typography.Text type="secondary">—</Typography.Text>;
    }
    return (
      <div className="flex flex-wrap gap-1">
        {entry.items.map((item, idx) => (
          <Tag key={`${entry.key}-${idx}-${item}`} style={{ marginInlineEnd: 0 }}>
            {item}
          </Tag>
        ))}
      </div>
    );
  }

  if (entry.kind === "object") {
    if (entry.entries.length === 0) {
      return <Typography.Text type="secondary">—</Typography.Text>;
    }
    return (
      <div className="space-y-1 pl-2" style={{ borderLeft: `2px solid ${borderColor}` }}>
        {entry.entries.map((sub) => (
          <div
            key={`${entry.key}.${sub.key}`}
            className="flex items-baseline justify-between gap-2"
          >
            <Typography.Text type="secondary" className="shrink-0">
              {sub.key}
            </Typography.Text>
            <Typography.Text className="min-w-0 break-all text-right">
              {sub.value || "—"}
            </Typography.Text>
          </div>
        ))}
      </div>
    );
  }

  return <Typography.Text className="min-w-0 break-all">{entry.value || "—"}</Typography.Text>;
}

/**
 * 文档详情右侧 SidePanel 只读「文档属性」区块（v3.6 验 7.5 / #127 走查增补）：
 * - 仅当文档开头存在合法 YAML Frontmatter 时渲染；
 * - 键值对清晰呈现，数组值以紧凑无彩底 `<Tag>` 展示。
 */
export function DocumentFrontmatterSection({ contentMarkdown }: DocumentFrontmatterSectionProps) {
  const { token } = theme.useToken();
  const parsed = useMemo(() => parseFrontmatterPreview(contentMarkdown), [contentMarkdown]);

  if (!parsed.hasFrontmatter || parsed.entries.length === 0) {
    return null;
  }

  return (
    <SidePanelSection
      title="文档属性"
      count={parsed.entries.length}
      variant="flush"
      testId="document-frontmatter-section"
    >
      <dl className="m-0 space-y-2">
        {parsed.entries.map((entry) => (
          <div
            key={entry.key}
            className="flex flex-col gap-1"
            data-testid={`frontmatter-entry-${entry.key}`}
          >
            <dt className="m-0">
              <Typography.Text type="secondary">{entry.key}</Typography.Text>
            </dt>
            <dd className="m-0">{renderEntryValue(entry, token.colorBorderSecondary)}</dd>
          </div>
        ))}
      </dl>
    </SidePanelSection>
  );
}

export function RawFrontmatterToggleBar({
  bodyStartLineOffset,
  showRawFrontmatter,
  onToggle,
}: {
  bodyStartLineOffset: number;
  showRawFrontmatter: boolean;
  onToggle: () => void;
}) {
  const { token } = theme.useToken();
  return (
    <div
      className="mb-1.5 flex items-center justify-between gap-2 px-3 pb-1.5"
      style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
    >
      <span style={{ color: token.colorTextTertiary }}>
        {showRawFrontmatter
          ? `原始属性行 L1–L${bodyStartLineOffset}`
          : `已隐藏 ${bodyStartLineOffset} 行属性块（正文自 L${bodyStartLineOffset + 1} 起算）`}
      </span>
      <Button
        type="text"
        size="small"
        icon={showRawFrontmatter ? <ChevronUp size={14} /> : <FileCode2 size={14} />}
        onClick={onToggle}
        data-testid="toggle-raw-frontmatter"
      >
        {showRawFrontmatter ? "收起原始属性行" : "查看原始属性行"}
      </Button>
    </div>
  );
}
