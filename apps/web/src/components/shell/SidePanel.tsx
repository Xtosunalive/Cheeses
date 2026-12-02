import { Button } from "@/components/ui/Button";
import { buildObsidianOpenUrl, copyTextToClipboard } from "@/lib/obsidian";
import { CheckOutlined, CopyOutlined, ExportOutlined } from "@ant-design/icons";
import { Tooltip } from "antd";
import { type ReactNode, useState } from "react";

export interface SidePanelProps {
  title: string;
  widthClass?: string;
  children: ReactNode;
}

export function SidePanel({ title, widthClass = "w-[268px]", children }: SidePanelProps) {
  return (
    <aside
      className={`${widthClass} shrink-0 border-l-hairline bg-[var(--surface-panel)] overflow-y-auto`}
      data-testid="side-panel"
    >
      <div className="h-11 shrink-0 flex items-center px-4 border-b-hairline">
        <h2 className="t-13 font-semibold text-[var(--text-primary)] m-0">{title}</h2>
      </div>
      <div className="divide-y divide-[var(--border-hairline)]">{children}</div>
    </aside>
  );
}

export function SidePanelSection({
  title,
  extra,
  children,
}: {
  title?: string;
  extra?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="px-4 py-3.5 space-y-2.5">
      {title || extra ? (
        <div className="flex items-center justify-between gap-2">
          {title ? (
            <h3 className="t-12 font-medium text-[var(--text-muted)] m-0">{title}</h3>
          ) : null}
          {extra}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export function ObsidianFileActions({
  libraryName,
  relativePath,
}: {
  libraryName: string;
  relativePath: string;
}) {
  const [copied, setCopied] = useState(false);
  const obsidianUrl = buildObsidianOpenUrl(libraryName, relativePath);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(relativePath);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div className="flex items-center gap-1.5 rounded-[6px] border-hairline bg-[var(--surface-elevated)] px-2.5 py-1.5">
      <Tooltip title="在 Obsidian 打开">
        <a
          href={obsidianUrl}
          className="flex flex-1 min-w-0 items-center gap-1.5 t-12 font-mono text-[var(--accent-text)] hover:underline break-all"
          data-testid="btn-open-obsidian"
        >
          <ExportOutlined className="shrink-0 text-[12px]" aria-hidden="true" />
          <span className="truncate" data-testid="side-panel-relative-path">
            {relativePath}
          </span>
        </a>
      </Tooltip>
      <Tooltip title={copied ? "已复制路径" : "复制相对路径"}>
        <Button
          variant="ghost"
          size="icon"
          icon={copied ? <CheckOutlined /> : <CopyOutlined />}
          onClick={handleCopy}
          aria-label={copied ? "已复制路径" : "复制相对路径"}
          data-testid="btn-copy-relative-path"
        />
      </Tooltip>
    </div>
  );
}
