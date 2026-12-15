import { copyTextToClipboard } from "@/lib/obsidian";
import { Button, Tooltip, Typography, theme } from "antd";
import { Check, ChevronDown, ChevronRight, ChevronUp, Code, Copy, FileCode2 } from "lucide-react";
import { useMemo, useState } from "react";
import { type FrontmatterEntry, parseFrontmatterPreview } from "./frontmatter-preview";

export interface DocumentFrontmatterSectionProps {
  contentMarkdown: string;
}

const URL_RE = /^https?:\/\/\S+$/i;
const DATE_OR_NUM_RE =
  /^(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?|-?\d+(?:\.\d+)?)$/;
const LONG_TEXT_THRESHOLD = 48;

function formatCompactUrl(url: string): string {
  return url.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/$/, "");
}

function CopyIconButton({ text, title }: { text: string; title: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Tooltip title={copied ? "已复制" : title} trigger={["hover", "focus"]}>
      <Button
        type="text"
        size="small"
        icon={copied ? <Check size={12} /> : <Copy size={12} />}
        aria-label={title}
        className="h-5! w-5! min-w-0! shrink-0 p-0!"
        onClick={(event) => {
          event.stopPropagation();
          void copyTextToClipboard(text).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          });
        }}
      />
    </Tooltip>
  );
}

function ScalarPropertyValue({
  value,
  expanded,
  onToggleExpand,
}: {
  value: string;
  expanded: boolean;
  onToggleExpand: () => void;
}) {
  const { token } = theme.useToken();
  if (!value) {
    return <span style={{ color: token.colorTextQuaternary }}>—</span>;
  }

  if (URL_RE.test(value)) {
    return (
      <div className="flex min-w-0 items-center gap-1">
        <a
          href={value}
          target="_blank"
          rel="noreferrer"
          title={value}
          className="min-w-0 flex-1 truncate hover:underline"
          style={{ color: token.colorLink }}
        >
          {formatCompactUrl(value)}
        </a>
        <CopyIconButton text={value} title="复制完整链接" />
      </div>
    );
  }

  if (DATE_OR_NUM_RE.test(value)) {
    return (
      <span className="font-mono tabular-nums" style={{ color: token.colorText }}>
        {value}
      </span>
    );
  }

  if (value.length > LONG_TEXT_THRESHOLD) {
    return (
      <div className="leading-[1.55]" style={{ color: token.colorText }}>
        <p className={expanded ? "m-0 break-words" : "m-0 line-clamp-3 break-words"}>{value}</p>
        <button
          type="button"
          onClick={onToggleExpand}
          className="micro mt-0.5 cursor-pointer border-0 bg-transparent p-0 font-medium hover:underline"
          style={{ color: token.colorLink }}
        >
          {expanded ? "收起" : "展开"}
        </button>
      </div>
    );
  }

  return (
    <span className="block break-words leading-[1.55]" style={{ color: token.colorText }}>
      {value}
    </span>
  );
}

function renderEntryValue(
  entry: FrontmatterEntry,
  expanded: boolean,
  onToggleExpand: () => void,
  token: ReturnType<typeof theme.useToken>["token"],
) {
  if (entry.kind === "list") {
    if (entry.items.length === 0) {
      return <span style={{ color: token.colorTextQuaternary }}>—</span>;
    }
    return (
      <div className="flex flex-wrap gap-1 py-0.5">
        {entry.items.map((item, idx) => (
          <span
            key={`${entry.key}-${idx}-${item}`}
            className="micro inline-flex items-center rounded-[4px] px-1.5 py-0.5 leading-tight"
            style={{
              background: token.colorFillTertiary,
              color: token.colorTextSecondary,
            }}
          >
            {item}
          </span>
        ))}
      </div>
    );
  }

  if (entry.kind === "object") {
    if (entry.entries.length === 0) {
      return <span style={{ color: token.colorTextQuaternary }}>—</span>;
    }
    return (
      <div
        className="space-y-1 pl-2"
        style={{ borderLeft: `2px solid ${token.colorBorderSecondary}` }}
      >
        {entry.entries.map((sub) => (
          <div
            key={`${entry.key}.${sub.key}`}
            className="flex items-baseline justify-between gap-2"
          >
            <span className="micro shrink-0" style={{ color: token.colorTextTertiary }}>
              {sub.key}
            </span>
            <span className="min-w-0 break-words text-right" style={{ color: token.colorText }}>
              {sub.value || "—"}
            </span>
          </div>
        ))}
      </div>
    );
  }

  return (
    <ScalarPropertyValue value={entry.value} expanded={expanded} onToggleExpand={onToggleExpand} />
  );
}

/**
 * 文档详情 & 搜索页右侧 SidePanel 只读「文档属性」区块（Obsidian 原生纯净双栏风格）：
 * - 固定左列属性名 + 右列按类型收口展示（链接精简可点、日期/数字等宽、长文本 3 行折叠、标签紧凑胶囊）；
 * - 支持折叠整个区块与 `</>` 一键就地查看/复制原始 YAML Frontmatter。
 */
export function DocumentFrontmatterSection({ contentMarkdown }: DocumentFrontmatterSectionProps) {
  const { token } = theme.useToken();
  const parsed = useMemo(() => parseFrontmatterPreview(contentMarkdown), [contentMarkdown]);
  const [collapsed, setCollapsed] = useState(false);
  const [showYaml, setShowYaml] = useState(false);
  const [copiedYaml, setCopiedYaml] = useState(false);
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});

  const rawYaml = useMemo(() => {
    if (!parsed.hasFrontmatter || parsed.bodyStartLineOffset <= 0) return "";
    return contentMarkdown.split(/\r?\n/).slice(0, parsed.bodyStartLineOffset).join("\n");
  }, [contentMarkdown, parsed.hasFrontmatter, parsed.bodyStartLineOffset]);

  if (!parsed.hasFrontmatter || parsed.entries.length === 0) {
    return null;
  }

  return (
    <section
      className="py-2.5"
      style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      data-testid="document-frontmatter-section"
    >
      <div className="flex items-center justify-between gap-2 pb-1.5">
        <button
          type="button"
          onClick={() => setCollapsed((prev) => !prev)}
          className="flex min-w-0 cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-left"
          aria-expanded={!collapsed}
          data-testid="frontmatter-collapse-toggle"
        >
          {collapsed ? (
            <ChevronRight size={14} style={{ color: token.colorTextQuaternary }} />
          ) : (
            <ChevronDown size={14} style={{ color: token.colorTextQuaternary }} />
          )}
          <h3 className="m-0 font-medium" style={{ color: token.colorTextTertiary }}>
            文档属性
          </h3>
          <span className="tabular-nums" style={{ color: token.colorTextQuaternary }}>
            {parsed.entries.length}
          </span>
        </button>

        <Tooltip
          title={showYaml ? "返回属性表" : "查看原始 YAML 属性"}
          trigger={["hover", "focus"]}
        >
          <Button
            type="text"
            size="small"
            icon={<Code size={14} />}
            aria-label={showYaml ? "返回属性表" : "查看原始 YAML 属性"}
            aria-pressed={showYaml}
            style={
              showYaml
                ? { background: token.colorFillSecondary, color: token.colorPrimary }
                : undefined
            }
            onClick={() => {
              if (collapsed) setCollapsed(false);
              setShowYaml((prev) => !prev);
            }}
            data-testid="frontmatter-toggle-yaml"
          />
        </Tooltip>
      </div>

      {collapsed ? null : showYaml ? (
        <div className="space-y-1.5 pt-0.5" data-testid="frontmatter-yaml-view">
          <div className="flex items-center justify-between px-0.5">
            <span className="micro font-mono" style={{ color: token.colorTextQuaternary }}>
              Frontmatter YAML
            </span>
            <button
              type="button"
              onClick={() => {
                void copyTextToClipboard(rawYaml).then(() => {
                  setCopiedYaml(true);
                  window.setTimeout(() => setCopiedYaml(false), 1500);
                });
              }}
              className="micro cursor-pointer border-0 bg-transparent p-0 font-medium hover:underline"
              style={{ color: token.colorLink }}
            >
              {copiedYaml ? "已复制" : "复制 YAML"}
            </button>
          </div>
          <pre
            className="micro m-0 overflow-x-auto whitespace-pre-wrap rounded-[6px] p-2.5 font-mono leading-[1.6] select-text"
            style={{
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
              color: token.colorTextSecondary,
            }}
          >
            {rawYaml}
          </pre>
        </div>
      ) : (
        <dl className="m-0 space-y-0.5">
          {parsed.entries.map((entry) => (
            <div
              key={entry.key}
              className="grid grid-cols-[76px_1fr] items-start gap-2 rounded-[5px] px-1 py-1"
              data-testid={`frontmatter-entry-${entry.key}`}
            >
              <dt
                className="m-0 truncate pt-[1px]"
                title={entry.key}
                style={{ color: token.colorTextTertiary }}
              >
                {entry.key}
              </dt>
              <dd className="m-0 min-w-0">
                {renderEntryValue(
                  entry,
                  Boolean(expandedKeys[entry.key]),
                  () =>
                    setExpandedKeys((prev) => ({
                      ...prev,
                      [entry.key]: !prev[entry.key],
                    })),
                  token,
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

export function countMarkdownWords(markdown: string): number {
  const parsed = parseFrontmatterPreview(markdown);
  const body =
    parsed.hasFrontmatter && parsed.bodyStartLineOffset > 0
      ? markdown.split(/\r?\n/).slice(parsed.bodyStartLineOffset).join("\n")
      : markdown;
  return body.replace(/\s+/g, "").length;
}

export function MarkdownSourcePreview({
  content,
  showLineNumbers = false,
}: {
  content: string;
  showLineNumbers?: boolean;
}) {
  const { token } = theme.useToken();
  const lines = content.split(/\r?\n/);
  return (
    <div
      className="overflow-x-auto rounded-[10px] py-3 font-mono leading-[1.7] select-text"
      style={{
        background: token.colorFillQuaternary,
        border: `1px solid ${token.colorBorderSecondary}`,
        color: token.colorTextSecondary,
      }}
      data-testid="document-markdown-source"
    >
      {showLineNumbers ? (
        lines.map((line, idx) => (
          <div key={`src-${idx + 1}`} className="grid grid-cols-[40px_1fr] gap-3 px-3">
            <span
              className="select-none text-right tabular-nums"
              style={{ color: token.colorTextQuaternary }}
            >
              {idx + 1}
            </span>
            <span className="whitespace-pre-wrap break-words">{line || "\u00A0"}</span>
          </div>
        ))
      ) : (
        <pre className="m-0 whitespace-pre-wrap break-words px-4 font-mono">{content}</pre>
      )}
    </div>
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
    <div className="mb-1 flex items-center justify-end gap-2 px-3">
      <Typography.Text className="micro" style={{ color: token.colorTextQuaternary }}>
        {showRawFrontmatter
          ? `L1–L${bodyStartLineOffset}`
          : `正文自 L${bodyStartLineOffset + 1} 起`}
      </Typography.Text>
      <Button
        type="text"
        size="small"
        icon={showRawFrontmatter ? <ChevronUp size={13} /> : <FileCode2 size={13} />}
        onClick={onToggle}
        style={{ color: token.colorTextTertiary }}
        data-testid="toggle-raw-frontmatter"
      >
        {showRawFrontmatter ? "收起原始属性行" : "查看原始属性行"}
      </Button>
    </div>
  );
}
