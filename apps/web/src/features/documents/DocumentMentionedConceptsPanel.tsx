import { ObsidianFileActions, SidePanelSection } from "@/components/shell/SidePanel";
import { ConceptStatusBadge, DocumentStatusBadge } from "@/components/shell/StatusBadge";
import { getConceptPaletteVars } from "@/lib/concept-palette";
import { formatLocatorLabel } from "@/lib/obsidian";
import { DownOutlined, RightOutlined } from "@ant-design/icons";
import { Button, Tag, theme } from "antd";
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

  const renderMentionRow = (entry: DocumentMentionEntry) => {
    const { item, entityKey, colorIndex, lines } = entry;
    const palette = getConceptPaletteVars(colorIndex);
    const isExpanded = activeEntityKey === entityKey;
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
          className="flex w-full cursor-pointer items-center justify-between gap-2 border-0 bg-transparent p-0 text-left"
          data-testid="btn-toggle-mentioned-concept"
        >
          <span className="flex min-w-0 items-center gap-2">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: palette.dot }}
              aria-hidden="true"
            />
            <span className="t-14 truncate font-medium" style={{ color: token.colorText }}>
              {item.name}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            <span
              className="t-12 font-mono tabular-nums"
              style={{ color: token.colorTextTertiary }}
            >
              {locatorText}
            </span>
            {isExpanded ? (
              <DownOutlined
                className="text-[10px]"
                style={{ color: token.colorTextTertiary }}
                aria-hidden="true"
              />
            ) : (
              <RightOutlined
                className="text-[10px]"
                style={{ color: token.colorTextTertiary }}
                aria-hidden="true"
              />
            )}
          </span>
        </button>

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
            <Button
              size="small"
              onClick={() => onRejectPending(item.pending_key!)}
              disabled={isRejecting}
              data-testid="btn-reject-mentioned-concept"
            >
              忽略
            </Button>
          </div>
        ) : isExpanded ? (
          <DocumentConceptReadingCard
            kind={item.kind}
            conceptId={item.id}
            pendingKey={item.pending_key}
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
            <div className="t-12" style={{ color: token.colorTextTertiary }}>
              原文标签（{sourceTags.length}）
            </div>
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
              className="t-12 cursor-pointer border-0 bg-transparent p-0 hover:underline"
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
              className="t-12 rounded-[6px] px-2.5 py-2"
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
                    <span className="inline-flex items-center gap-1.5">
                      <ConceptStatusBadge certification="pending" formatStatus="valid" />
                      <span
                        className="t-12 tabular-nums"
                        style={{ color: token.colorTextTertiary }}
                      >
                        （{pendingMentions.length}）
                      </span>
                    </span>
                    <span className="t-12" style={{ color: token.colorTextTertiary }}>
                      按行号排序
                    </span>
                  </div>
                  <div className="space-y-1.5">{pendingMentions.map(renderMentionRow)}</div>
                </div>
              ) : null}

              {certifiedMentions.length > 0 ? (
                <div className="space-y-1.5" data-testid="mentioned-group-certified">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5">
                      <ConceptStatusBadge certification="certified" formatStatus="valid" />
                      <span
                        className="t-12 tabular-nums"
                        style={{ color: token.colorTextTertiary }}
                      >
                        （{certifiedMentions.length}）
                      </span>
                    </span>
                    {pendingMentions.length === 0 ? (
                      <span className="t-12" style={{ color: token.colorTextTertiary }}>
                        按行号排序
                      </span>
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
