import { ObsidianFileActions, SidePanelSection } from "@/components/shell/SidePanel";
import { getConceptPaletteVars } from "@/lib/concept-palette";
import type { DocumentResolvedDomain, Domain } from "@cheeses/shared";
import { normalizeTerm } from "@cheeses/shared";
import { Button, Popconfirm, Tag, Tooltip, Typography, theme } from "antd";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useMemo } from "react";
import type { DocumentConceptDrawerTarget } from "./DocumentConceptDrawerHost";
import { DocumentConceptReadingCard } from "./DocumentConceptReadingCard";
import { DocumentDomainsSection } from "./DocumentDomainsSection";
import type { DocumentMentionEntry } from "./document-mentions";

export interface DocumentMentionedConceptsPanelProps {
  relativePath: string;
  libraryName: string;
  sourceTags: string[];
  /** v1.3「所属知识域」节：逐域命中来源明细（恒在节，零命中显「未归类」）。 */
  resolvedDomains: DocumentResolvedDomain[];
  customDomains: Domain[];
  domainTogglePendingId: string | null;
  onOpenZone: (zoneId: string) => void;
  onToggleDocumentDomain: (domain: Domain, nextLinked: boolean) => void;
  enrichedMentions: DocumentMentionEntry[];
  pendingMentions: DocumentMentionEntry[];
  certifiedMentions: DocumentMentionEntry[];
  activeEntityKey: string | null;
  activeLineIndex: number;
  docCertifiedEntityById: Map<string, { entityKey: string; colorIndex: number; name: string }>;
  onSelectConceptEntity: (entityKey: string, clickedLineNo?: number) => void;
  onClearHighlight: () => void;
  onRejectPending: (pendingKey: string) => void;
  isRejecting: boolean;
  onOpenEditDrawer: (target: DocumentConceptDrawerTarget) => void;
  onJumpLineIndex: (nextIndex: number) => void;
  onOpenFullConcept: (entry: DocumentMentionEntry) => void;
  onOpenInGraph: (conceptId: string) => void;
  /** 「AI 发现」收进「本文概念」卡头右上（状态与触发动作同卡，对齐「编译状态 + 立即扫描」先例）。 */
  onRunDiscovery: () => void;
  isDiscovering: boolean;
}

export function DocumentMentionedConceptsPanel({
  relativePath,
  libraryName,
  sourceTags,
  resolvedDomains,
  customDomains,
  domainTogglePendingId,
  onOpenZone,
  onToggleDocumentDomain,
  enrichedMentions,
  pendingMentions,
  certifiedMentions,
  activeEntityKey,
  activeLineIndex,
  docCertifiedEntityById,
  onSelectConceptEntity,
  onClearHighlight,
  onRejectPending,
  isRejecting,
  onOpenEditDrawer,
  onJumpLineIndex,
  onOpenFullConcept,
  onOpenInGraph,
  onRunDiscovery,
  isDiscovering,
}: DocumentMentionedConceptsPanelProps) {
  const { token } = theme.useToken();

  // 1A：仅当本文出现同名概念时在折叠行展示截断简介，无重名保持单行清爽。
  const duplicateNameSet = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of enrichedMentions) {
      const norm = normalizeTerm(entry.item.name);
      if (!norm) continue;
      counts.set(norm, (counts.get(norm) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [norm, count] of counts) {
      if (count >= 2) dups.add(norm);
    }
    return dups;
  }, [enrichedMentions]);

  const renderMentionRow = (entry: DocumentMentionEntry) => {
    const { item, entityKey, colorIndex, lines } = entry;
    const palette = getConceptPaletteVars(colorIndex);
    const isExpanded = activeEntityKey === entityKey;
    const showDisambiguationSummary =
      !isExpanded && Boolean(item.summary) && duplicateNameSet.has(normalizeTerm(item.name));
    const firstLineNo = lines[0] ?? null;
    // ADR-098：位置摘要弱灰小字 `L<行> · N处`（单处仅 `L<行>`），废「共 X 处」长句式。
    const locatorText =
      firstLineNo == null
        ? ""
        : lines.length > 1
          ? `L${firstLineNo} · ${lines.length}处`
          : `L${firstLineNo}`;

    const openEditDrawer = () => {
      if (item.kind === "certified" && item.id) {
        onOpenEditDrawer({
          kind: "certified",
          entityKey,
          conceptId: item.id,
          name: item.name,
          lineNo: firstLineNo,
        });
      } else if (item.kind === "pending" && item.pending_key) {
        onOpenEditDrawer({
          kind: "pending",
          entityKey,
          pendingKey: item.pending_key,
          name: item.name,
          lineNo: firstLineNo,
        });
      }
    };

    return (
      <div
        key={entityKey}
        className="group relative rounded-[8px] px-2.5 py-2 transition-all"
        style={
          // ADR-078 行内去卡：默认态零边框零底色，展开态保留调色环（与正文 8 色高亮同源映射）
          isExpanded
            ? { border: `1px solid ${palette.dot}`, boxShadow: `0 0 0 1px ${palette.border}` }
            : undefined
        }
        data-testid="mentioned-concept-row"
        data-concept-name={item.name}
        data-concept-kind={item.kind}
        data-concept-key={entityKey}
        data-color-index={colorIndex}
        data-expanded={isExpanded ? "true" : "false"}
      >
        {/* ADR-098：单行两层信息 + 行尾轻量动作，待确认与已确认行高对齐；已确认行置灰归档 */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onSelectConceptEntity(entityKey)}
            aria-expanded={isExpanded}
            aria-controls={isExpanded ? `mentioned-reading-card-${entityKey}` : undefined}
            className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 border-0 bg-transparent p-0 text-left"
            data-testid="btn-toggle-mentioned-concept"
          >
            <span className="flex min-w-0 items-center gap-2">
              {/* ADR-078 圆点全站唯一语义 = 确认状态（已确认柔和绿 / 待确认琥珀），8px 对齐 §三.8；
              正文高亮的 8 色映射仍由 data-color-index 与展开态调色环承载 */}
              <span
                role="img"
                title={item.kind === "certified" ? "已确认" : "待确认"}
                aria-label={item.kind === "certified" ? "已确认" : "待确认"}
                className="h-2 w-2 shrink-0 rounded-full"
                style={{
                  backgroundColor:
                    item.kind === "certified" ? token.colorSuccess : token.colorWarning,
                }}
              />
              <span
                className="truncate font-medium"
                style={{
                  color: item.kind === "certified" ? token.colorTextSecondary : token.colorText,
                }}
              >
                {item.name}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1.5">
              <span
                className="font-mono tabular-nums micro"
                style={{ color: token.colorTextTertiary }}
                data-testid="mentioned-concept-locator"
              >
                {locatorText}
              </span>
              {isExpanded ? (
                <ChevronDown style={{ color: token.colorTextTertiary }} aria-hidden="true" />
              ) : (
                <ChevronRight style={{ color: token.colorTextTertiary }} aria-hidden="true" />
              )}
            </span>
          </button>
          {/* ADR-098 二轮修订：浏览/决策拆开——确认/忽略为悬停/键盘焦点浮现的极轻文字操作，
          右缘覆盖定位区、零布局位移；平时安静如纯文本列表 */}
          {!isExpanded && item.kind === "pending" && item.pending_key ? (
            <div
              className="absolute inset-y-0 right-0 flex items-center gap-0.5 pl-8 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100"
              style={{ background: token.colorBgContainer }}
            >
              <Button
                type="text"
                size="small"
                className="px-1.5"
                onClick={openEditDrawer}
                data-testid="btn-confirm-mentioned-concept"
              >
                确认
              </Button>
              {/* AC-R7-07：永久忽略统一 Popconfirm，明确写清「以后不会再出现」 */}
              <Popconfirm
                title="确认永久忽略该待确认概念？"
                description="忽略后写入永久驳回记录，该候选以后不会再出现。"
                okText="永久忽略"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={() => onRejectPending(item.pending_key!)}
              >
                <Button
                  type="text"
                  size="small"
                  className="px-1.5"
                  disabled={isRejecting}
                  data-testid="btn-reject-mentioned-concept"
                >
                  忽略
                </Button>
              </Popconfirm>
            </div>
          ) : null}
        </div>

        {showDisambiguationSummary && item.summary ? (
          <Typography.Text
            type="secondary"
            ellipsis={{ tooltip: item.summary }}
            className="mt-0.5 block pl-[18px]"
            data-testid="mentioned-concept-disambiguation-summary"
          >
            {item.summary}
          </Typography.Text>
        ) : null}

        {isExpanded ? (
          <DocumentConceptReadingCard
            kind={item.kind}
            conceptId={item.id}
            pendingKey={item.pending_key}
            containerId={`mentioned-reading-card-${entityKey}`}
            lines={lines}
            activeLineIndex={activeLineIndex}
            docCertifiedEntityById={docCertifiedEntityById}
            onJumpLineIndex={onJumpLineIndex}
            onSelectPeerConcept={(peerKey) => onSelectConceptEntity(peerKey)}
            onOpenEditDrawer={openEditDrawer}
            onOpenFullConcept={() => onOpenFullConcept(entry)}
            onOpenInGraph={onOpenInGraph}
            onRejectPending={
              item.kind === "pending" && item.pending_key
                ? () => onRejectPending(item.pending_key!)
                : undefined
            }
            isRejecting={isRejecting}
          />
        ) : null}
      </div>
    );
  };

  return (
    <>
      {/* ① 外部动作：与概念详情右侧栏第 1 节对齐（同步状态已收进页头，ADR-084）；flush 形态见 ADR-098 */}
      <SidePanelSection variant="flush">
        <div className="flex flex-wrap items-center gap-1.5">
          <ObsidianFileActions libraryName={libraryName} relativePath={relativePath} />
        </div>
      </SidePanelSection>

      {/* ② 所属知识域 */}
      <DocumentDomainsSection
        resolvedDomains={resolvedDomains}
        customDomains={customDomains}
        domainTogglePendingId={domainTogglePendingId}
        onOpenZone={onOpenZone}
        onToggleDocumentDomain={onToggleDocumentDomain}
        variant="flush"
      />

      {/* ③ 原文标签（裸数字计数，无则隐藏） */}
      {sourceTags.length > 0 ? (
        <SidePanelSection title="原文标签" count={sourceTags.length} variant="flush">
          <div className="flex flex-wrap gap-1.5" data-testid="document-source-tags">
            {sourceTags.map((tag) => (
              <Tag key={tag} style={{ marginInlineEnd: 0 }}>
                #{tag}
              </Tag>
            ))}
          </div>
        </SidePanelSection>
      ) : null}

      {/* ④ 本文概念（裸数字计数，按状态分组与行号升序） */}
      <SidePanelSection
        title="本文概念"
        count={enrichedMentions.length}
        variant="flush"
        extra={
          <div className="flex items-center gap-2">
            <Tooltip
              title="识别本文中的候选概念并进入待确认；不在「语义编译 → 允许范围」内时将就地请求单次确认"
              trigger={["hover", "focus"]}
            >
              <Button
                size="small"
                onClick={onRunDiscovery}
                loading={isDiscovering}
                data-testid="action-ai-discover"
              >
                AI 发现
              </Button>
            </Tooltip>
            {activeEntityKey ? (
              <button
                type="button"
                onClick={onClearHighlight}
                className="cursor-pointer border-0 bg-transparent p-0 hover:underline"
                style={{ color: token.colorPrimary }}
                data-testid="btn-clear-concept-highlight"
              >
                清除高亮
              </button>
            ) : null}
          </div>
        }
      >
        <div data-testid="document-mentioned-concepts" className="space-y-3">
          {enrichedMentions.length === 0 ? (
            <p className="m-0" style={{ color: token.colorTextTertiary }}>
              本文暂未发现关联或待确认概念
            </p>
          ) : (
            <>
              {pendingMentions.length > 0 ? (
                <div className="space-y-1.5" data-testid="mentioned-group-pending">
                  {/* 用户裁决（2026-12-05）：分组头计数与状态灯一并退役——总量由节标题
                  「本文概念（N）」唯一承担，待确认行以「确认 / 忽略」动作自明（ADR-098 单行化） */}
                  <div className="space-y-1.5">{pendingMentions.map(renderMentionRow)}</div>
                </div>
              ) : null}

              {certifiedMentions.length > 0 ? (
                <div className="space-y-1.5" data-testid="mentioned-group-certified">
                  <div className="space-y-1.5">{certifiedMentions.map(renderMentionRow)}</div>
                </div>
              ) : null}
            </>
          )}
        </div>
      </SidePanelSection>
    </>
  );
}
