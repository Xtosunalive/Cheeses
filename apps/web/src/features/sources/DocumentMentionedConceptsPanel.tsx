import { SidePanelSection } from "@/components/shell/SidePanel";
import { Button, Popconfirm, theme } from "antd";
import { useEffect, useRef, useState } from "react";
import type { DocumentConceptDrawerTarget } from "./DocumentConceptDrawerHost";
import type { DocumentMentionEntry } from "./document-mentions";

export interface DocumentMentionedConceptsPanelProps {
  enrichedMentions: DocumentMentionEntry[];
  pendingMentions: DocumentMentionEntry[];
  certifiedMentions: DocumentMentionEntry[];
  /** 当前正文选中/定位的概念（正文高亮唯一数据源；清单行仅作轻量定位指示）。 */
  activeEntityKey: string | null;
  onClearHighlight: () => void;
  onRejectPending: (pendingKey: string) => void;
  isRejecting: boolean;
  onOpenEditDrawer: (target: DocumentConceptDrawerTarget) => void;
  /**
   * 清单即导航：点击条目原地展开真实行定位并触发 `onLocateConcept(entityKey, lineNo)`，
   * 滚动正文至对应行并在词旁弹出轻量浮卡。
   */
  onLocateConcept: (entityKey: string, lineNo: number) => void;
}

interface MentionRowProps {
  readonly entry: DocumentMentionEntry;
  readonly isActive: boolean;
  readonly isExpanded: boolean;
  readonly selectedLineNo: number | undefined;
  readonly isRejecting: boolean;
  readonly onToggleExpand: (
    entityKey: string,
    firstLineNo: number | null,
    hasLines: boolean,
  ) => void;
  readonly onLocateLine: (entityKey: string, lineNo: number) => void;
  readonly onRejectPending: (pendingKey: string) => void;
  readonly onOpenEditDrawer: (target: DocumentConceptDrawerTarget) => void;
}

function MentionRow({
  entry,
  isActive,
  isExpanded,
  selectedLineNo,
  isRejecting,
  onToggleExpand,
  onLocateLine,
  onRejectPending,
  onOpenEditDrawer,
}: MentionRowProps) {
  const { token } = theme.useToken();
  const { item, entityKey, colorIndex, lines } = entry;
  const uniqueLines = Array.from(new Set(lines));
  const firstLineNo = uniqueLines[0] ?? null;
  const expanded = isExpanded && uniqueLines.length > 0;
  const activeLineNo = selectedLineNo ?? firstLineNo;
  const locatorText =
    firstLineNo == null
      ? ""
      : uniqueLines.length > 1
        ? `${uniqueLines.length} 处`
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
      className="rounded-md px-1.5 py-1 transition-colors"
      style={isActive || expanded ? { background: token.colorFillTertiary } : undefined}
      data-testid="mentioned-concept-row"
      data-concept-name={item.name}
      data-concept-kind={item.kind}
      data-concept-key={entityKey}
      data-color-index={colorIndex}
      data-active={isActive ? "true" : undefined}
      data-expanded={expanded ? "true" : undefined}
    >
      <div className="group relative flex min-h-7 items-center gap-1.5">
        <button
          type="button"
          onClick={() => onToggleExpand(entityKey, firstLineNo, uniqueLines.length > 0)}
          aria-expanded={uniqueLines.length > 0 ? expanded : undefined}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left"
          data-testid="btn-locate-mentioned-concept"
        >
          {item.kind === "pending" ? (
            <span
              role="img"
              title="待确认"
              aria-label="待确认"
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: token.colorWarning }}
            />
          ) : null}
          <span
            className="truncate"
            style={{ color: isActive || expanded ? token.colorText : token.colorTextSecondary }}
          >
            {item.name}
          </span>
        </button>
        {!expanded && firstLineNo != null ? (
          <span
            className="micro shrink-0 font-mono tabular-nums"
            style={{ color: token.colorTextTertiary }}
            data-testid="mentioned-concept-locator"
          >
            {locatorText}
          </span>
        ) : null}
        {item.kind === "pending" && item.pending_key ? (
          <div
            className="absolute inset-y-0 right-0 flex items-center gap-0.5 pl-8 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100"
            style={{
              background: isActive || expanded ? token.colorFillTertiary : token.colorBgContainer,
            }}
            data-testid="mentioned-concept-pending-actions"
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
      {expanded ? (
        <div className="mt-1.5 flex flex-wrap gap-1.5 pl-3.5" data-testid="mentioned-concept-lines">
          {uniqueLines.map((lineNo) => (
            <Button
              key={lineNo}
              size="small"
              type={activeLineNo === lineNo ? "primary" : "default"}
              onClick={() => onLocateLine(entityKey, lineNo)}
              data-testid={`btn-locate-concept-line-${lineNo}`}
            >
              第 {lineNo} 行
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * 「本文概念」分区（v3.13 W3 收敛）：
 * - 仅列有效已确认（不亮灯）与待补全（8px 琥珀灯），绝不引入格式异常项与红灯；
 * - 未展开时行尾展示简洁位置摘要（单处 `L<n>` / 多处 `N 处`）；
 * - 点击概念条目原地展开/收起真实行定位列表（`第 N 行`），首次展开定位到首行，
 *   点击任意行号按钮跳转高亮对应正文行；
 * - 待确认行保留悬停/聚焦时的「确认 / 忽略（Popconfirm）」动作。
 */
export function DocumentMentionedConceptsPanel({
  pendingMentions,
  certifiedMentions,
  activeEntityKey,
  onClearHighlight,
  onRejectPending,
  isRejecting,
  onOpenEditDrawer,
  onLocateConcept,
}: DocumentMentionedConceptsPanelProps) {
  const { token } = theme.useToken();
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [selectedLineByKey, setSelectedLineByKey] = useState<Record<string, number>>({});
  const prevActiveKeyRef = useRef(activeEntityKey);

  useEffect(() => {
    const prevActiveKey = prevActiveKeyRef.current;
    prevActiveKeyRef.current = activeEntityKey;
    setExpandedKey((prev) => {
      if (!prev) return prev;
      if (activeEntityKey && activeEntityKey !== prev) return null;
      if (prevActiveKey !== null && activeEntityKey === null && prev === prevActiveKey) return null;
      return prev;
    });
  }, [activeEntityKey]);

  const visiblePending = pendingMentions.filter((entry) => entry.item.kind === "pending");
  const visibleCertified = certifiedMentions.filter((entry) => entry.item.kind === "certified");
  const totalCount = visiblePending.length + visibleCertified.length;

  const handleToggleExpand = (entityKey: string, firstLineNo: number | null, hasLines: boolean) => {
    if (!hasLines) {
      if (firstLineNo != null) onLocateConcept(entityKey, firstLineNo);
      return;
    }
    if (expandedKey === entityKey) {
      setExpandedKey(null);
      return;
    }
    setExpandedKey(entityKey);
    if (firstLineNo != null) {
      setSelectedLineByKey((prev) => ({ ...prev, [entityKey]: firstLineNo }));
      onLocateConcept(entityKey, firstLineNo);
    }
  };

  const handleLocateLine = (entityKey: string, lineNo: number) => {
    setSelectedLineByKey((prev) => ({ ...prev, [entityKey]: lineNo }));
    onLocateConcept(entityKey, lineNo);
  };

  const renderGroup = (entries: DocumentMentionEntry[], testId: string) => (
    <div className="space-y-0.5" data-testid={testId}>
      <div className="space-y-0.5">
        {entries.map((entry) => (
          <MentionRow
            key={entry.entityKey}
            entry={entry}
            isActive={activeEntityKey === entry.entityKey}
            isExpanded={expandedKey === entry.entityKey}
            selectedLineNo={selectedLineByKey[entry.entityKey]}
            isRejecting={isRejecting}
            onToggleExpand={handleToggleExpand}
            onLocateLine={handleLocateLine}
            onRejectPending={onRejectPending}
            onOpenEditDrawer={onOpenEditDrawer}
          />
        ))}
      </div>
    </div>
  );

  return (
    <SidePanelSection
      title="本文概念"
      count={totalCount}
      variant="flush"
      testId="document-mentioned-concepts-section"
      extra={
        activeEntityKey ? (
          <button
            type="button"
            onClick={() => {
              setExpandedKey(null);
              onClearHighlight();
            }}
            className="cursor-pointer border-0 bg-transparent p-0 hover:underline"
            style={{ color: token.colorPrimary }}
            data-testid="btn-clear-concept-highlight"
          >
            清除高亮
          </button>
        ) : undefined
      }
    >
      <div data-testid="document-mentioned-concepts" className="space-y-0.5">
        {totalCount === 0 ? (
          <p className="m-0" style={{ color: token.colorTextTertiary }}>
            本文暂未发现关联或待确认概念
          </p>
        ) : (
          <>
            {visiblePending.length > 0
              ? renderGroup(visiblePending, "mentioned-group-pending")
              : null}
            {visibleCertified.length > 0
              ? renderGroup(visibleCertified, "mentioned-group-certified")
              : null}
          </>
        )}
      </div>
    </SidePanelSection>
  );
}
