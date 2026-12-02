import { Button } from "@/components/ui/Button";
import { buildObsidianOpenUrl, copyTextToClipboard } from "@/lib/obsidian";
import { CheckOutlined, CopyOutlined, ExportOutlined } from "@ant-design/icons";
import { Button as AntButton } from "antd";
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
    <div className="space-y-2">
      <div
        className="rounded-[6px] border-hairline bg-[var(--surface-elevated)] px-2.5 py-1.5 t-12 text-[var(--text-secondary)] break-all font-mono"
        data-testid="side-panel-relative-path"
      >
        {relativePath}
      </div>
      <div className="flex flex-col gap-1.5">
        <AntButton
          size="small"
          block
          href={obsidianUrl}
          icon={
            <span aria-hidden="true">
              <ExportOutlined />
            </span>
          }
          data-testid="btn-open-obsidian"
        >
          在 Obsidian 打开
        </AntButton>
        <Button
          variant="ghost"
          size="sm"
          icon={copied ? <CheckOutlined /> : <CopyOutlined />}
          onClick={handleCopy}
          className="w-full"
          data-testid="btn-copy-relative-path"
        >
          {copied ? "已复制路径" : "复制相对路径"}
        </Button>
      </div>
    </div>
  );
}
