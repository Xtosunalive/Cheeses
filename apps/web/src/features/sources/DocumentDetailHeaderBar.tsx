import { DocumentStatusBadge, PiiBadge } from "@/components/shell/StatusBadge";
import { Alert, Button, Segmented, Switch, Tooltip, theme } from "antd";
import { Code2, Ellipsis, Eye } from "lucide-react";
import { useEffect, useState } from "react";
import { countMarkdownWords } from "./DocumentFrontmatterSection";

/**
 * 文档详情页头横幅与标题条（从 DocumentDetailView 拆出保持单组件 ≤400 行）：
 * 漂移核对横幅（已核对更新基线）、动作错误就地呈现（绝不弹窗）、返回原概念与
 * PII 系统只读标记；「AI 发现」入口收进侧栏「本文概念」卡头（状态与触发动作同卡）。
 * v3.6.2 / M41：48px 顶对齐行（与文档树顶栏、右侧检查器 Tabs 头同高同起边）；
 * 阅读与源码切换为纯图标（Tooltip + aria 名称 + 键盘可达）。
 * 验收修订：正文已有内容 H1 大标题——页头不再重复显示粗体标题；字数 / 行号 / 速收
 * 等低频开关收进右上角「···」轻量面板（Popover），页头只留徽标、切换器与更多入口。
 */
export function DocumentDetailHeaderBar(props: {
  readonly docStatus: "synced" | "drifted";
  readonly piiTagged?: boolean;
  readonly piiHitSummary?: string;
  readonly fromConceptId?: string;
  readonly fromConceptName?: string;
  readonly actionError?: string | null;
  readonly onDismissActionError: () => void;
  readonly onAcknowledge: () => void;
  readonly isAcknowledging: boolean;
  readonly onOpenCertifiedConcept: (conceptId: string) => void;
  /** v1.4（ADR-086）：速收模式（会话级，默认关；开启后划词松手即暂存待确认概念，不弹工具条）。 */
  readonly quickStashMode?: boolean;
  readonly onQuickStashModeChange?: (next: boolean) => void;
  /** 正文 Markdown（用于统计不含 Frontmatter 的约字数）。 */
  readonly contentMarkdown?: string;
  /** 是否显示正文左侧原始行号槽（默认关，保持 Obsidian 纯净阅读态）。 */
  readonly showLineNumbers?: boolean;
  readonly onShowLineNumbersChange?: (next: boolean) => void;
  /** 阅读视图模式：实时预览 / Markdown 源码。 */
  readonly viewMode?: "preview" | "source";
  readonly onViewModeChange?: (next: "preview" | "source") => void;
  /** v3.0 M22（方案 1）：本文最近一次语义发现失败的简明原因；有值时页头呈单行告警并支持原地重跑。 */
  readonly discoveryError?: string | null;
  readonly isRetryingDiscovery?: boolean;
  readonly onRetryDiscovery?: () => void;
  readonly onOpenLogs?: () => void;
}) {
  const { token } = theme.useToken();
  const [moreOpen, setMoreOpen] = useState(false);

  // 更多面板外点 / Esc 关闭（自有受控渲染，不依赖浮层组件的隐式触发链）
  useEffect(() => {
    if (!moreOpen) return;
    const handleMouseDown = (event: MouseEvent) => {
      const el = event.target as HTMLElement | null;
      if (!el) return;
      if (el.closest('[data-testid="document-header-more-panel"]')) return;
      if (el.closest('[data-testid="document-header-more"]')) return;
      setMoreOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMoreOpen(false);
      }
    };
    window.addEventListener("mousedown", handleMouseDown, true);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handleMouseDown, true);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [moreOpen]);
  const wordCount =
    props.contentMarkdown !== undefined ? countMarkdownWords(props.contentMarkdown) : undefined;
  return (
    <>
      {props.docStatus === "drifted" ? (
        <Alert
          type="warning"
          showIcon
          title="检测到原文有改动，核对无误后可更新基线。"
          data-testid="document-drifted-banner"
          action={
            <Button
              type="primary"
              size="small"
              onClick={props.onAcknowledge}
              loading={props.isAcknowledging}
              data-testid="btn-acknowledge-document"
            >
              {props.isAcknowledging ? "更新中..." : "已核对，更新基线"}
            </Button>
          }
        />
      ) : null}

      {props.discoveryError ? (
        <Alert
          type="error"
          showIcon
          title={`上次 AI 发现失败：${props.discoveryError}`}
          data-testid="document-discovery-failed-banner"
          action={
            <div className="flex items-center gap-1">
              {props.onRetryDiscovery ? (
                <Button
                  size="small"
                  loading={props.isRetryingDiscovery}
                  onClick={props.onRetryDiscovery}
                  data-testid="btn-retry-document-discovery"
                >
                  重试发现
                </Button>
              ) : null}
              {props.onOpenLogs ? (
                <Button
                  type="link"
                  size="small"
                  onClick={props.onOpenLogs}
                  data-testid="btn-goto-discovery-logs"
                >
                  运行日志
                </Button>
              ) : null}
            </div>
          }
        />
      ) : null}

      {props.actionError ? (
        <Alert
          type="error"
          showIcon
          closable
          title={props.actionError}
          onClose={props.onDismissActionError}
        />
      ) : null}

      <div
        className="flex h-12 shrink-0 items-center gap-2.5"
        style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
        data-testid="document-detail-header-bar"
      >
        {props.fromConceptId ? (
          <Button
            size="small"
            className="shrink-0"
            onClick={() => props.onOpenCertifiedConcept(props.fromConceptId!)}
            data-testid="btn-back-to-source-concept"
          >
            {props.fromConceptName ? `返回「${props.fromConceptName}」` : "返回原概念"}
          </Button>
        ) : null}
        <span className="min-w-0 flex-1" aria-hidden="true" />

        <div className="flex shrink-0 items-center gap-2.5">
          <DocumentStatusBadge status={props.docStatus} testId="doc-detail-status-badge" />
          {props.piiTagged ? (
            <PiiBadge
              tooltip={
                props.piiHitSummary
                  ? `含敏感信息：${props.piiHitSummary}`
                  : "含敏感信息（系统只读标记）"
              }
              testId="document-detail-pii-tag"
            />
          ) : null}
          {props.onViewModeChange ? (
            <Segmented<"preview" | "source">
              size="small"
              value={props.viewMode ?? "preview"}
              onChange={props.onViewModeChange}
              options={[
                {
                  value: "preview",
                  label: (
                    <Tooltip title="阅读：实时预览" trigger={["hover", "focus"]}>
                      <span
                        aria-label="实时预览"
                        title="实时预览"
                        className="lead inline-flex h-6 cursor-pointer items-center justify-center px-1"
                      >
                        <Eye aria-hidden="true" />
                      </span>
                    </Tooltip>
                  ),
                },
                {
                  value: "source",
                  label: (
                    <Tooltip title="源码：Markdown 原文" trigger={["hover", "focus"]}>
                      <span
                        aria-label="Markdown 源码"
                        title="Markdown 源码"
                        className="lead inline-flex h-6 cursor-pointer items-center justify-center px-1"
                      >
                        <Code2 aria-hidden="true" />
                      </span>
                    </Tooltip>
                  ),
                },
              ]}
              data-testid="document-view-mode-segmented"
            />
          ) : null}
          {props.onShowLineNumbersChange ||
          props.onQuickStashModeChange ||
          wordCount !== undefined ? (
            <div className="relative">
              <Button
                type="text"
                size="small"
                icon={<Ellipsis aria-hidden="true" />}
                aria-label="更多阅读选项"
                aria-haspopup="true"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen((prev) => !prev)}
                data-testid="document-header-more"
                className="px-1.5!"
              />
              {moreOpen ? (
                <div
                  className="absolute top-full right-0 z-40 mt-1.5 flex min-w-[190px] flex-col gap-2.5 rounded-[8px] p-3"
                  style={{
                    background: token.colorBgElevated,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    boxShadow: token.boxShadowSecondary,
                  }}
                  data-testid="document-header-more-panel"
                >
                  {wordCount !== undefined ? (
                    <div
                      className="flex items-center justify-between gap-4"
                      data-testid="document-word-count"
                    >
                      <span className="micro" style={{ color: token.colorTextTertiary }}>
                        字数
                      </span>
                      <span
                        className="micro tabular-nums"
                        style={{ color: token.colorTextSecondary }}
                      >
                        约 {wordCount.toLocaleString()} 字
                      </span>
                    </div>
                  ) : null}
                  {props.onShowLineNumbersChange ? (
                    <div className="flex items-center justify-between gap-4">
                      <span className="micro" style={{ color: token.colorTextTertiary }}>
                        原始行号
                      </span>
                      <Switch
                        size="small"
                        checked={props.showLineNumbers === true}
                        onChange={props.onShowLineNumbersChange}
                        aria-label="显示行号"
                        data-testid="toggle-line-numbers"
                      />
                    </div>
                  ) : null}
                  {props.onQuickStashModeChange ? (
                    <div className="flex items-center justify-between gap-4">
                      <span className="micro" style={{ color: token.colorTextTertiary }}>
                        速收模式
                      </span>
                      <Tooltip
                        title="划词松手即暂存为待确认概念，不弹工具条（仅本次阅读生效）"
                        trigger={["hover", "focus"]}
                      >
                        <Switch
                          size="small"
                          checked={props.quickStashMode === true}
                          onChange={props.onQuickStashModeChange}
                          aria-label="速收模式"
                          data-testid="toggle-quick-stash-mode"
                        />
                      </Tooltip>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
}
