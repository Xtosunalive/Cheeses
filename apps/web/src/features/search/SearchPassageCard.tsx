import { PiiBadge } from "@/components/shell/StatusBadge";
import { toast } from "@/lib/toast";
import { Button, Popconfirm, Tooltip, Typography, theme } from "antd";
import { ArrowUpRight, ChevronDown, ChevronUp, Undo2 } from "lucide-react";
import { useState } from "react";
import type { MockSearchPassageItem, PassageLinkKind } from "./mock-search-data";

export interface SearchPassageCardProps {
  passage: MockSearchPassageItem;
  userMark: PassageLinkKind | null;
  onMarkLink: (passageId: string, kind: PassageLinkKind) => void;
  onUndoMark: (passageId: string) => void;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
}

const LINK_ACTIONS: readonly PassageLinkKind[] = ["更正", "后续", "同事件"];

export function SearchPassageCard({
  passage,
  userMark,
  onMarkLink,
  onUndoMark,
  onOpenDocument,
}: SearchPassageCardProps) {
  const { token } = theme.useToken();
  const [contextExpanded, setContextExpanded] = useState(false);

  const matchLabel = passage.matchMode === "same_passage" ? "同段" : "跨段";
  const dateLabel = passage.eventDate ?? "无日期";

  return (
    <article
      className="rounded-[10px] p-4"
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid={`search-passage-card-${passage.id}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenDocument(passage.documentId, passage.lineStart)}
            className="inline-flex min-w-0 cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-left font-medium hover:underline"
            style={{ color: token.colorText }}
            data-testid={`passage-doc-jump-${passage.id}`}
          >
            <span className="truncate">{passage.documentTitle}</span>
            <ArrowUpRight aria-hidden="true" />
          </button>
          {passage.hasPii ? <PiiBadge /> : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <span
            className="micro rounded px-1.5 py-0.5 font-medium"
            style={{
              background:
                passage.matchMode === "same_passage"
                  ? token.colorFillSecondary
                  : token.colorFillQuaternary,
              color:
                passage.matchMode === "same_passage" ? token.colorText : token.colorTextSecondary,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
            data-testid={`passage-match-mode-${passage.id}`}
          >
            {matchLabel}
          </span>
          <span
            className="micro rounded px-1.5 py-0.5"
            style={{
              background: token.colorFillQuaternary,
              color: token.colorTextTertiary,
            }}
          >
            {passage.kindLabel}
          </span>
          <span className="micro tabular-nums" style={{ color: token.colorTextTertiary }}>
            {dateLabel}
          </span>
        </div>
      </div>

      {contextExpanded && passage.contextBefore.length > 0 ? (
        <div
          className="mt-3 space-y-1 rounded-[6px] px-3 py-2"
          style={{
            background: token.colorFillQuaternary,
            color: token.colorTextTertiary,
          }}
          data-testid={`passage-context-before-${passage.id}`}
        >
          {passage.contextBefore.map((line) => (
            <div key={line} className="micro">
              {line}
            </div>
          ))}
        </div>
      ) : null}

      <Typography.Paragraph className="m-0 mt-2.5" style={{ color: token.colorText }}>
        {passage.content}
      </Typography.Paragraph>

      {contextExpanded && passage.contextAfter.length > 0 ? (
        <div
          className="mt-2 space-y-1 rounded-[6px] px-3 py-2"
          style={{
            background: token.colorFillQuaternary,
            color: token.colorTextTertiary,
          }}
          data-testid={`passage-context-after-${passage.id}`}
        >
          {passage.contextAfter.map((line) => (
            <div key={line} className="micro">
              {line}
            </div>
          ))}
        </div>
      ) : null}

      {passage.followUps.length > 0 ? (
        <div
          className="mt-3 space-y-2 pl-3"
          style={{ borderLeft: `2px solid ${token.colorBorderSecondary}` }}
          data-testid={`passage-followups-${passage.id}`}
        >
          <div className="micro font-medium" style={{ color: token.colorTextSecondary }}>
            关联记录
          </div>
          {passage.followUps.map((followUp) => (
            <div key={followUp.id} className="space-y-0.5">
              <div className="micro flex flex-wrap items-center gap-2">
                <span
                  className="rounded px-1.5 py-0.5 font-medium"
                  style={{
                    background: token.colorFillQuaternary,
                    color: token.colorTextSecondary,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  {followUp.linkKind}
                </span>
                <button
                  type="button"
                  onClick={() => onOpenDocument(followUp.documentId, followUp.lineStart)}
                  className="cursor-pointer border-0 bg-transparent p-0 font-medium hover:underline"
                  style={{ color: token.colorLink }}
                >
                  {followUp.documentTitle}（L{followUp.lineStart}）
                </button>
                <span className="tabular-nums" style={{ color: token.colorTextTertiary }}>
                  {followUp.eventDate ?? "无日期"}
                </span>
              </div>
              <div className="micro" style={{ color: token.colorTextSecondary }}>
                {followUp.excerpt}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <div
        className="mt-3 flex flex-wrap items-center justify-between gap-2 pt-2.5"
        style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <Tooltip title={contextExpanded ? "收起上下文" : "展开上下文"}>
            <Button
              size="small"
              type="text"
              icon={contextExpanded ? <ChevronUp /> : <ChevronDown />}
              aria-label={contextExpanded ? "收起上下文" : "展开上下文"}
              onClick={() => setContextExpanded((prev) => !prev)}
              data-testid={`passage-expand-context-${passage.id}`}
            />
          </Tooltip>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {userMark ? (
            <div className="flex items-center gap-1.5">
              <span
                className="micro inline-flex items-center gap-1.5 rounded px-2 py-0.5"
                style={{
                  background: token.colorFillQuaternary,
                  color: token.colorText,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
                data-testid={`passage-marked-badge-${passage.id}`}
              >
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ background: token.colorSuccess }}
                />
                已标为{userMark}
              </span>
              <Popconfirm
                title="确认撤销该关联？"
                description="撤销后将移除本条关联记录，原文档不受影响。"
                okText="确认撤销"
                cancelText="取消"
                onConfirm={() => {
                  onUndoMark(passage.id);
                  toast.success("已撤销关联");
                }}
              >
                <Tooltip title="撤销关联">
                  <Button
                    size="small"
                    type="text"
                    icon={<Undo2 />}
                    aria-label="撤销关联"
                    data-testid={`passage-undo-mark-${passage.id}`}
                  />
                </Tooltip>
              </Popconfirm>
            </div>
          ) : (
            LINK_ACTIONS.map((kind) => (
              <Button
                key={kind}
                size="small"
                onClick={() => {
                  onMarkLink(passage.id, kind);
                  toast.success(`已标为${kind}`);
                }}
                data-testid={`passage-mark-${kind}-${passage.id}`}
              >
                标为{kind}
              </Button>
            ))
          )}
        </div>
      </div>
    </article>
  );
}
