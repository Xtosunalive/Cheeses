import { buildObsidianOpenUrl, copyTextToClipboard } from "@/lib/obsidian";
import { CheckOutlined, CopyOutlined, ExportOutlined } from "@ant-design/icons";
import { Button, Tooltip, theme } from "antd";
import { type ReactNode, useState } from "react";

export interface SidePanelProps {
  /** Visual h2 title. Omit it when the panel heading would duplicate page-level info. */
  title?: string;
  /** Accessible name for the aside landmark; falls back to `title` when omitted. */
  ariaLabel?: string;
  widthClass?: string;
  children: ReactNode;
}

export function SidePanel({
  title,
  ariaLabel,
  widthClass = "w-[268px]",
  children,
}: SidePanelProps) {
  const { token } = theme.useToken();

  return (
    <aside
      className={`${widthClass} shrink-0 overflow-y-auto p-3`}
      style={{
        background: token.colorBgLayout,
        borderLeft: `1px solid ${token.colorBorderSecondary}`,
      }}
      aria-label={ariaLabel ?? title}
      data-testid="side-panel"
    >
      {title ? (
        <div className="flex h-9 shrink-0 items-center px-1 pb-1.5">
          <h2 className="m-0 font-semibold" style={{ color: token.colorText }}>
            {title}
          </h2>
        </div>
      ) : null}
      <div className="space-y-2.5">{children}</div>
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
  const { token } = theme.useToken();

  return (
    <section
      className="space-y-2.5 rounded-[8px] p-3"
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
    >
      {title || extra ? (
        <div className="flex items-center justify-between gap-2">
          {title ? (
            <h3 className="m-0 font-medium" style={{ color: token.colorTextTertiary }}>
              {title}
            </h3>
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
  showCopyPath = true,
}: {
  libraryName: string;
  relativePath: string;
  showCopyPath?: boolean;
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
    <div className="inline-flex shrink-0 items-center gap-1" data-testid="obsidian-file-actions">
      <Tooltip title={`在 Obsidian 打开：${relativePath}`}>
        <Button
          size="small"
          href={obsidianUrl}
          icon={
            <span aria-hidden="true" className="inline-flex items-center">
              <ExportOutlined />
            </span>
          }
          data-testid="btn-open-obsidian"
        >
          Obsidian
        </Button>
      </Tooltip>
      {showCopyPath ? (
        <Tooltip title={copied ? "已复制路径" : `复制路径：${relativePath}`}>
          <Button
            type="text"
            size="small"
            icon={copied ? <CheckOutlined /> : <CopyOutlined />}
            onClick={handleCopy}
            aria-label={copied ? "已复制路径" : "复制路径"}
            data-testid="btn-copy-relative-path"
          />
        </Tooltip>
      ) : null}
    </div>
  );
}
