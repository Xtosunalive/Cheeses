import { copyTextToClipboard } from "@/lib/obsidian";
import { parsePropertyValue } from "@/lib/property-value";
import { Button, Tooltip, theme } from "antd";
import { Check, Copy } from "lucide-react";
import { useMemo, useState } from "react";

function CopyLinkButton({ text, title }: { text: string; title: string }) {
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

export interface PropertyValueProps {
  value: string | null | undefined;
  /** 长文本是否默认 3 行截断并显示展开/收起（默认 true）。 */
  collapsible?: boolean;
  /** 纯链接右侧是否展示快捷复制按钮（默认 true）。 */
  showCopyButton?: boolean;
}

/**
 * 全站实体属性值统一只读展示原语：
 * 文档属性（DocumentFrontmatterSection）与概念属性（DetailPrimitives#PropertyList）唯一复用。
 */
export function PropertyValue({
  value,
  collapsible = true,
  showCopyButton = true,
}: PropertyValueProps) {
  const { token } = theme.useToken();
  const [expanded, setExpanded] = useState(false);
  const parsed = useMemo(() => parsePropertyValue(value), [value]);

  if (parsed.kind === "empty") {
    return <span style={{ color: token.colorTextQuaternary }}>—</span>;
  }

  if (parsed.kind === "link") {
    return (
      <div className="flex min-w-0 items-center gap-1">
        <a
          href={parsed.url}
          target="_blank"
          rel="noreferrer"
          title={parsed.url}
          className="min-w-0 flex-1 truncate hover:underline"
          style={{ color: token.colorLink }}
        >
          {parsed.label}
        </a>
        {showCopyButton ? <CopyLinkButton text={parsed.url} title="复制完整链接" /> : null}
      </div>
    );
  }

  if (parsed.kind === "date" || parsed.kind === "number") {
    return (
      <span
        className="font-mono tabular-nums"
        style={{ color: token.colorText }}
        title={parsed.raw !== parsed.display ? parsed.raw : undefined}
      >
        {parsed.display}
      </span>
    );
  }

  if (parsed.kind === "rich_text") {
    return (
      <span className="block break-words leading-[1.55]" style={{ color: token.colorText }}>
        {parsed.segments.map((seg) =>
          seg.kind === "link" ? (
            <a
              key={seg.key}
              href={seg.url}
              target="_blank"
              rel="noreferrer"
              title={seg.url}
              className="hover:underline"
              style={{ color: token.colorLink }}
            >
              {seg.label}
            </a>
          ) : (
            <span key={seg.key}>{seg.text}</span>
          ),
        )}
      </span>
    );
  }

  if (collapsible && parsed.isLong) {
    return (
      <div className="leading-[1.55]" style={{ color: token.colorText }}>
        <p className={expanded ? "m-0 break-words" : "m-0 line-clamp-3 break-words"}>
          {parsed.text}
        </p>
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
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
      {parsed.text}
    </span>
  );
}
