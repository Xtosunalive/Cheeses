import { SidePanelSection } from "@/components/shell/SidePanel";
import { normalizeTerm } from "@cheeses/shared";
import { Button, Popconfirm, Tooltip, theme } from "antd";
import { useMemo } from "react";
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
   * M41 验收修订：清单即导航——点击行滚动正文至对应行并在词旁弹出轻量浮卡；
   * 详情展示与清单互斥，右侧不再内嵌展开详情卡。
   */
  onLocateConcept: (entityKey: string, lineNo: number) => void;
  /** 「AI 发现」收进「本文概念」节头右上（状态与触发动作同节）。 */
  onRunDiscovery: () => void;
  isDiscovering: boolean;
}

/**
 * 「本文概念」分区（v3.6.2 / M41 验收修订为纯概念导航清单）：
 * 单行 = 6px 确认状态圆点 + 概念名 + 右对齐 `L<n>` 行号；点击滚动正文并在词旁弹浮卡，
 * 概念详情（简介 / 要点 / 自由属性 / 图谱）统一由浮卡承载，右侧清单零内嵌详情；
 * 待确认行保留悬停「确认 / 忽略」决策位（ADR-098 轻量动作，浏览与决策分离）。
 */
export function DocumentMentionedConceptsPanel({
  enrichedMentions,
  pendingMentions,
  certifiedMentions,
  activeEntityKey,
  onClearHighlight,
  onRejectPending,
  isRejecting,
  onOpenEditDrawer,
  onLocateConcept,
  onRunDiscovery,
  isDiscovering,
}: DocumentMentionedConceptsPanelProps) {
  const { token } = theme.useToken();

  const renderMentionRow = (entry: DocumentMentionEntry) => {
    const { item, entityKey, colorIndex, lines } = entry;
    const isActive = activeEntityKey === entityKey;
    const firstLineNo = lines[0] ?? null;
    // ADR-098：位置摘要弱灰等宽 `L<行> · N处`（单处仅 `L<行>`），右对齐裸数字语义。
    const locatorText =
      firstLineNo == null
        ? ""
        : lines.length > 1
          ? `L${firstLineNo}·${lines.length}`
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
        className="group relative flex min-h-7 items-center gap-1.5 rounded-md px-1 py-0.5 transition-colors"
        style={isActive ? { background: token.colorFillTertiary } : undefined}
        data-testid="mentioned-concept-row"
        data-concept-name={item.name}
        data-concept-kind={item.kind}
        data-concept-key={entityKey}
        data-color-index={colorIndex}
        data-active={isActive ? "true" : undefined}
      >
        {/* ADR-078 圆点全站唯一语义 = 确认状态（已确认柔和绿 / 待确认琥珀） */}
        <button
          type="button"
          onClick={() => firstLineNo != null && onLocateConcept(entityKey, firstLineNo)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left"
          data-testid="btn-locate-mentioned-concept"
        >
          <span
            role="img"
            title={item.kind === "certified" ? "已确认" : "待确认"}
            aria-label={item.kind === "certified" ? "已确认" : "待确认"}
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{
              backgroundColor: item.kind === "certified" ? token.colorSuccess : token.colorWarning,
            }}
          />
          <span
            className="truncate"
            style={{ color: isActive ? token.colorText : token.colorTextSecondary }}
          >
            {item.name}
          </span>
        </button>
        {firstLineNo != null ? (
          <span
            className="micro shrink-0 font-mono tabular-nums"
            style={{ color: token.colorTextTertiary }}
            data-testid="mentioned-concept-locator"
          >
            {locatorText}
          </span>
        ) : null}
        {/* ADR-098：确认/忽略为悬停/键盘焦点浮现的极轻文字操作，右缘覆盖定位区 */}
        {item.kind === "pending" && item.pending_key ? (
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
    );
  };

  return (
    <SidePanelSection
      title="本文概念"
      count={enrichedMentions.length}
      variant="flush"
      testId="document-mentioned-concepts-section"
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
      <div data-testid="document-mentioned-concepts" className="space-y-0.5">
        {enrichedMentions.length === 0 ? (
          <p className="m-0" style={{ color: token.colorTextTertiary }}>
            本文暂未发现关联或待确认概念
          </p>
        ) : (
          <>
            {pendingMentions.length > 0 ? (
              <div className="space-y-0.5" data-testid="mentioned-group-pending">
                {/* 用户裁决（2026-12-05）：分组头计数与状态灯一并退役——总量由节标题
                「本文概念（N）」唯一承担，待确认行以「确认 / 忽略」动作自明 */}
                <div className="space-y-0.5">{pendingMentions.map(renderMentionRow)}</div>
              </div>
            ) : null}

            {certifiedMentions.length > 0 ? (
              <div className="space-y-0.5" data-testid="mentioned-group-certified">
                <div className="space-y-0.5">{certifiedMentions.map(renderMentionRow)}</div>
              </div>
            ) : null}
          </>
        )}
      </div>
    </SidePanelSection>
  );
}
