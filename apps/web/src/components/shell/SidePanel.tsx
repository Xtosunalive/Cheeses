import { buildObsidianOpenUrl, copyTextToClipboard } from "@/lib/obsidian";
import { Button, Tooltip, theme } from "antd";
import { Check, Copy, ExternalLink } from "lucide-react";
import { type ReactNode, useState } from "react";

export interface SidePanelProps {
  /** Visual h2 title. Omit it when the panel heading would duplicate page-level info. */
  title?: string;
  /** Accessible name for the aside landmark; falls back to `title` when omitted. */
  ariaLabel?: string;
  widthClass?: string;
  /**
   * v3.6.2 / M41 验收修订：贴顶形态——撤内边距，children 直接从面板顶部排布
   * （文档检查器 Tabs 头与树栏/阅读页头 48px 顶对齐）；缺省形态零变化。
   */
  flush?: boolean;
  children: ReactNode;
}

export function SidePanel({
  title,
  ariaLabel,
  widthClass = "w-[300px]",
  flush = false,
  children,
}: SidePanelProps) {
  const { token } = theme.useToken();

  return (
    <aside
      className={`${widthClass} shrink-0 overflow-y-auto ${flush ? "" : "p-3"}`}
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
      {flush ? children : <div className="space-y-2.5">{children}</div>}
    </aside>
  );
}

export function SidePanelSection({
  title,
  count,
  extra,
  testId,
  variant,
  children,
}: {
  title?: string;
  /** 节标题右侧裸数字计数（ADR-070 / ADR-084，禁止拼中文括号）。 */
  count?: number;
  extra?: ReactNode;
  /** 组件测试锚点（契约 07 §三.9：如 document-resolved-domains）。 */
  testId?: string;
  /**
   * v2.0 M18 增补（ADR-098 / 契约 07 §三）：文档侧栏专用轻量形态——撤独立厚卡边框，
   * 改细分隔线组织节与节。缺省形态零变化，仅供文档侧栏三节使用，其余页面零波及。
   */
  variant?: "flush";
  children: ReactNode;
}) {
  const { token } = theme.useToken();
  const isFlush = variant === "flush";

  return (
    <section
      className={isFlush ? "space-y-2.5 py-3" : "space-y-2.5 rounded-[8px] p-3"}
      style={
        isFlush
          ? { borderBottom: `1px solid ${token.colorBorderSecondary}` }
          : {
              background: token.colorBgContainer,
              border: `1px solid ${token.colorBorderSecondary}`,
            }
      }
      data-testid={testId}
    >
      {title || extra ? (
        <div className="flex items-center justify-between gap-2">
          {title ? (
            <div className="flex min-w-0 items-baseline gap-1.5">
              <h3 className="m-0 font-medium" style={{ color: token.colorTextTertiary }}>
                {title}
              </h3>
              {count !== undefined && count > 0 ? (
                <span className="tabular-nums" style={{ color: token.colorTextQuaternary }}>
                  {count}
                </span>
              ) : null}
            </div>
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
  tooltipPlacement,
  iconOnly = false,
}: {
  libraryName: string;
  relativePath: string;
  showCopyPath?: boolean;
  /** 浮层内使用时向左弹出，避免遮挡卡片正文；默认保持 antd top。 */
  tooltipPlacement?: "top" | "left";
  /** 图谱浮卡等紧凑面使用：仅渲染 32×32 图标钮，文案由 Tooltip / aria-label 承载（ADR-082）。 */
  iconOnly?: boolean;
}) {
  const { token } = theme.useToken();
  const [copied, setCopied] = useState(false);
  const obsidianUrl = buildObsidianOpenUrl(libraryName, relativePath);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(relativePath);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  const openButton = (
    <Tooltip title={`在 Obsidian 打开：${relativePath}`} placement={tooltipPlacement}>
      <Button
        size={iconOnly ? "middle" : "small"}
        type={iconOnly ? "text" : "default"}
        href={obsidianUrl}
        icon={
          <span aria-hidden="true" className="inline-flex items-center">
            <ExternalLink />
          </span>
        }
        aria-label={iconOnly ? `在 Obsidian 打开：${relativePath}` : undefined}
        style={
          iconOnly
            ? {
                width: token.controlHeight,
                height: token.controlHeight,
                padding: 0,
                background: token.colorFillQuaternary,
              }
            : undefined
        }
        data-testid="btn-open-obsidian"
      >
        {iconOnly ? null : "Obsidian"}
      </Button>
    </Tooltip>
  );

  if (iconOnly) {
    // 紧凑面：仅外链图标钮（复制路径不进入浮卡，保持底部透气）
    return openButton;
  }

  return (
    <div className="inline-flex shrink-0 items-center gap-1" data-testid="obsidian-file-actions">
      {openButton}
      {showCopyPath ? (
        <Tooltip
          title={copied ? "已复制路径" : `复制路径：${relativePath}`}
          placement={tooltipPlacement}
        >
          <Button
            type="text"
            size="small"
            icon={copied ? <Check /> : <Copy />}
            onClick={handleCopy}
            aria-label={copied ? "已复制路径" : "复制路径"}
            data-testid="btn-copy-relative-path"
          />
        </Tooltip>
      ) : null}
    </div>
  );
}
