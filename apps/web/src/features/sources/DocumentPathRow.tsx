import { buildObsidianOpenUrl, copyTextToClipboard } from "@/lib/obsidian";
import { Tooltip, theme } from "antd";
import { Check, Copy, ExternalLink } from "lucide-react";
import { useState } from "react";

export interface DocumentPathRowProps {
  libraryName: string;
  relativePath: string;
}

/**
 * 文档属性「原文路径」行（v3.6.2 / M41 从「本文概念」节迁入文档属性组）：
 * 路径单行省略、title 提供完整内容；复制图标与路径同行（复制完整值）；
 * 保留既有 Obsidian 快捷打开能力（与收件箱/搜索侧栏同一 Obsidian URL 规则）。
 */
export function DocumentPathRow({ libraryName, relativePath }: DocumentPathRowProps) {
  const { token } = theme.useToken();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(relativePath);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div
      className="grid grid-cols-[76px_1fr] items-start gap-2 rounded-[5px] px-1 py-1"
      data-testid="document-path-row"
    >
      <span
        className="m-0 truncate pt-[1px]"
        title="原文路径"
        style={{ color: token.colorTextTertiary }}
      >
        原文路径
      </span>
      <div className="flex min-w-0 items-center gap-1">
        <span
          className="min-w-0 flex-1 truncate font-mono"
          title={relativePath}
          style={{ color: token.colorText }}
        >
          {relativePath}
        </span>
        <Tooltip title={copied ? "已复制完整路径" : "复制完整路径"} trigger={["hover", "focus"]}>
          <button
            type="button"
            onClick={() => void handleCopy()}
            aria-label={copied ? "已复制完整路径" : "复制完整路径"}
            className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0"
            style={{ color: token.colorTextTertiary }}
            data-testid="btn-copy-document-path"
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
          </button>
        </Tooltip>
        <Tooltip title={`在 Obsidian 打开：${relativePath}`} trigger={["hover", "focus"]}>
          <a
            href={buildObsidianOpenUrl(libraryName, relativePath)}
            aria-label={`在 Obsidian 打开：${relativePath}`}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded"
            style={{ color: token.colorTextTertiary }}
            data-testid="btn-open-obsidian-path"
          >
            <ExternalLink size={12} />
          </a>
        </Tooltip>
      </div>
    </div>
  );
}
