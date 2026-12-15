import { PiiBadge } from "@/components/shell/StatusBadge";
import type {
  PassageFollowupCandidate,
  PassageLinkRelationType,
  PassageRecord,
} from "@cheeses/shared";
import { Alert, Button, Empty, Popconfirm, Spin, Tooltip, Typography, theme } from "antd";
import { Check, Undo2 } from "lucide-react";
import { useState } from "react";
import { PASSAGE_LINK_RELATION_LABELS } from "./search-workbench-helpers";

const LINK_ACTIONS: readonly PassageLinkRelationType[] = ["corrects", "followup", "same_event"];

export interface SearchPassageFollowupsProps {
  basePassage: PassageRecord;
  loading: boolean;
  error: unknown;
  items: readonly PassageFollowupCandidate[];
  onRetry: () => void;
  onMarkFollowup: (
    sourcePassage: PassageRecord,
    targetPassage: PassageRecord,
    relationType: PassageLinkRelationType,
  ) => Promise<void>;
  onUndoLink: (linkId: string) => Promise<void>;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
}

function formatLinkedDirection(cand: PassageFollowupCandidate): string {
  const linked = cand.linked;
  if (!linked) return "";
  if (linked.relation_type === "corrects") {
    return linked.direction === "outgoing"
      ? "已标为更正（此记录更正了当前原段）"
      : "已标为更正（当前原段更正了此记录）";
  }
  return `已标为${PASSAGE_LINK_RELATION_LABELS[linked.relation_type]}`;
}

export function SearchPassageFollowups({
  basePassage,
  loading,
  error,
  items,
  onRetry,
  onMarkFollowup,
  onUndoLink,
  onOpenDocument,
}: SearchPassageFollowupsProps) {
  const { token } = theme.useToken();
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  if (loading) {
    return (
      <div className="flex justify-center py-3" data-testid="passage-followups-loading">
        <Spin size="small" />
      </div>
    );
  }

  if (error) {
    return (
      <Alert
        type="error"
        showIcon
        title="加载后续原段失败"
        description={error instanceof Error ? error.message : "请重试"}
        action={
          <Button size="small" onClick={onRetry}>
            重试
          </Button>
        }
        className="mt-3"
        data-testid="passage-followups-error"
      />
    );
  }

  if (items.length === 0) {
    return (
      <div className="py-3" data-testid="passage-followups-empty">
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无跨篇同锚点后续原段" />
      </div>
    );
  }

  return (
    <div
      className="mt-3 space-y-2.5 pl-3"
      style={{ borderLeft: `2px solid ${token.colorBorderSecondary}` }}
      data-testid={`passage-followups-candidates-${basePassage.passage_id}`}
    >
      {items.map((cand) => {
        const p = cand.passage;
        const isBusy = mutatingId === p.passage_id;
        return (
          <div
            key={p.passage_id}
            className="space-y-1.5 rounded-[8px] p-3"
            style={{
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
            data-testid={`followup-candidate-${p.passage_id}`}
          >
            <div className="micro flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => onOpenDocument(p.document_id, p.start_line)}
                  className="cursor-pointer border-0 bg-transparent p-0 font-medium hover:underline"
                  style={{ color: token.colorLink }}
                >
                  {p.document_title || p.relative_path}（L{p.start_line}）
                </button>
                <span className="tabular-nums" style={{ color: token.colorTextTertiary }}>
                  {p.event_date ?? "日期未知"}
                </span>
                {p.pii_tagged ? <PiiBadge /> : null}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                {cand.matched_anchors.map((a) => (
                  <span
                    key={`${a.kind}:${a.value}`}
                    className="rounded px-1.5 py-0.5 font-mono"
                    style={{
                      background: token.colorBgContainer,
                      color: token.colorTextTertiary,
                      border: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    {a.value}
                  </span>
                ))}
              </div>
            </div>

            <Typography.Paragraph className="m-0" style={{ color: token.colorText }}>
              {p.content}
            </Typography.Paragraph>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {cand.linked ? (
                <>
                  <span
                    className="micro inline-flex items-center gap-1 font-medium"
                    style={{ color: token.colorSuccess }}
                    data-testid={`followup-confirmed-${p.passage_id}`}
                  >
                    <Check aria-hidden="true" />
                    {formatLinkedDirection(cand)}
                  </span>
                  <Popconfirm
                    title="确认撤销该关联？"
                    description="撤销后将移除本条关联记录，原文档不受影响。"
                    okText="确认撤销"
                    cancelText="取消"
                    onConfirm={async () => {
                      if (!cand.linked) return;
                      setMutatingId(p.passage_id);
                      try {
                        await onUndoLink(cand.linked.link_id);
                      } finally {
                        setMutatingId(null);
                      }
                    }}
                  >
                    <Tooltip title="撤销关联" trigger={["hover", "focus"]}>
                      <Button
                        size="small"
                        type="text"
                        loading={isBusy}
                        icon={<Undo2 />}
                        aria-label="撤销关联"
                        data-testid={`followup-undo-${cand.linked.link_id}`}
                      />
                    </Tooltip>
                  </Popconfirm>
                </>
              ) : (
                <div className="flex flex-wrap items-center gap-1.5">
                  {(basePassage.event_date && p.event_date && p.event_date < basePassage.event_date
                    ? (["same_event"] as const)
                    : LINK_ACTIONS
                  ).map((kind) => (
                    <Button
                      key={kind}
                      size="small"
                      loading={isBusy}
                      disabled={isBusy}
                      onClick={async () => {
                        setMutatingId(p.passage_id);
                        try {
                          await onMarkFollowup(basePassage, p, kind);
                        } finally {
                          setMutatingId(null);
                        }
                      }}
                      data-testid={`followup-mark-${kind}-${p.passage_id}`}
                    >
                      标为{PASSAGE_LINK_RELATION_LABELS[kind]}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
