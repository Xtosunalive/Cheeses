import { ObsidianFileActions, SidePanelSection } from "@/components/shell/SidePanel";
import { ConceptStatusDot, DocumentStatusBadge } from "@/components/shell/StatusBadge";
import { getConceptPaletteVars } from "@/lib/concept-palette";
import { formatLocatorLabel } from "@/lib/obsidian";
import { normalizeTerm } from "@cheeses/shared";
import { Button, Popconfirm, Tag, Typography, theme } from "antd";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useMemo } from "react";
import type { DocumentConceptDrawerTarget } from "./DocumentConceptDrawerHost";
import { DocumentConceptReadingCard } from "./DocumentConceptReadingCard";
import type { DocumentMentionEntry } from "./document-mentions";

export interface DocumentMentionedConceptsPanelProps {
  status: "synced" | "drifted";
  relativePath: string;
  libraryName: string;
  sourceTags: string[];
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
}

export function DocumentMentionedConceptsPanel({
  status,
  relativePath,
  libraryName,
  sourceTags,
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
    const locatorText =
      lines.length > 1
        ? `${formatLocatorLabel(item.locator)} 共 ${lines.length} 处`
        : formatLocatorLabel(item.locator);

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
        className="rounded-[8px] px-2.5 py-2 transition-all"
        style={{
          background: token.colorBgContainer,
          border: `1px solid ${token.colorBorderSecondary}`,
          ...(isExpanded
            ? {
                borderColor: palette.dot,
                boxShadow: `0 0 0 1px ${palette.border}`,
              }
            : {}),
        }}
        data-testid="mentioned-concept-row"
        data-concept-name={item.name}
        data-concept-kind={item.kind}
        data-concept-key={entityKey}
        data-color-index={colorIndex}
        data-expanded={isExpanded ? "true" : "false"}
      >
        <button
          type="button"
          onClick={() => onSelectConceptEntity(entityKey)}
          aria-expanded={isExpanded}
          aria-controls={isExpanded ? `mentioned-reading-card-${entityKey}` : undefined}
          className="flex w-full cursor-pointer items-center justify-between gap-2 border-0 bg-transparent p-0 text-left"
          data-testid="btn-toggle-mentioned-concept"
        >
          <span className="flex min-w-0 items-center gap-2">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: palette.dot }}
              aria-hidden="true"
            />
            <span className="truncate font-medium" style={{ color: token.colorText }}>
              {item.name}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            <span className="font-mono tabular-nums" style={{ color: token.colorTextTertiary }}>
              {locatorText}
            </span>
            {isExpanded ? (
              <ChevronDown style={{ color: token.colorTextTertiary }} aria-hidden="true" />
            ) : (
              <ChevronRight style={{ color: token.colorTextTertiary }} aria-hidden="true" />
            )}
          </span>
        </button>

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

        {!isExpanded && item.kind === "pending" && item.pending_key ? (
          <div className="mt-2 flex items-center justify-end gap-1.5">
            <Button
              type="primary"
              size="small"
              onClick={openEditDrawer}
              data-testid="btn-confirm-mentioned-concept"
            >
              去确认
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
                size="small"
                disabled={isRejecting}
                data-testid="btn-reject-mentioned-concept"
              >
                忽略
              </Button>
            </Popconfirm>
          </div>
        ) : isExpanded ? (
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
      {/* Basic metadata pinned first: sync status + unified Obsidian jump + source tags */}
      <SidePanelSection>
        <div className="flex items-center justify-between gap-2">
          <DocumentStatusBadge status={status} testId="doc-detail-status-badge" />
          <ObsidianFileActions libraryName={libraryName} relativePath={relativePath} />
        </div>
        {sourceTags.length > 0 ? (
          <div className="space-y-1.5 pt-1">
            <div style={{ color: token.colorTextTertiary }}>原文标签（{sourceTags.length}）</div>
            <div className="flex flex-wrap gap-1.5" data-testid="document-source-tags">
              {sourceTags.map((tag) => (
                <Tag key={tag} style={{ marginInlineEnd: 0 }}>
                  #{tag}
                </Tag>
              ))}
            </div>
          </div>
        ) : null}
      </SidePanelSection>

      {/* Concepts section: grouped by status, sorted ascending by line number */}
      <SidePanelSection
        title={`本文概念（${enrichedMentions.length}）`}
        extra={
          activeEntityKey ? (
            <button
              type="button"
              onClick={onClearHighlight}
              className="cursor-pointer border-0 bg-transparent p-0 hover:underline"
              style={{ color: token.colorPrimary }}
              data-testid="btn-clear-concept-highlight"
            >
              清除高亮
            </button>
          ) : null
        }
      >
        <div data-testid="document-mentioned-concepts" className="space-y-3">
          {enrichedMentions.length === 0 ? (
            <div
              className="rounded-[6px] px-2.5 py-2"
              style={{
                background: token.colorBgContainer,
                border: `1px solid ${token.colorBorderSecondary}`,
                color: token.colorTextTertiary,
              }}
            >
              本文暂未发现关联或待确认概念
            </div>
          ) : (
            <>
              {pendingMentions.length > 0 ? (
                <div className="space-y-1.5" data-testid="mentioned-group-pending">
                  <div className="flex items-center justify-between gap-2">
                    {/* v1.2 状态灯收敛（ADR-068 ⑧）：分组头用纯色状态灯承载文案 */}
                    <span className="inline-flex items-center gap-1.5">
                      <ConceptStatusDot certification="pending" formatStatus="valid" />
                      <span className="tabular-nums" style={{ color: token.colorTextTertiary }}>
                        （{pendingMentions.length}）
                      </span>
                    </span>
                    <span style={{ color: token.colorTextTertiary }}>按行号排序</span>
                  </div>
                  <div className="space-y-1.5">{pendingMentions.map(renderMentionRow)}</div>
                </div>
              ) : null}

              {certifiedMentions.length > 0 ? (
                <div className="space-y-1.5" data-testid="mentioned-group-certified">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5">
                      <ConceptStatusDot certification="certified" formatStatus="valid" />
                      <span className="tabular-nums" style={{ color: token.colorTextTertiary }}>
                        （{certifiedMentions.length}）
                      </span>
                    </span>
                    {pendingMentions.length === 0 ? (
                      <span style={{ color: token.colorTextTertiary }}>按行号排序</span>
                    ) : null}
                  </div>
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
