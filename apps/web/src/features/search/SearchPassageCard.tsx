import { PiiBadge } from "@/components/shell/StatusBadge";
import { useComparisonSample } from "@/features/sources";
import { passagesApiClient } from "@/lib/api-client-passages";
import { toast } from "@/lib/toast";
import type { PassageFollowupCandidate, PassageRecord } from "@cheeses/shared";
import { Button, Spin, Tooltip, Typography, theme } from "antd";
import { ArrowUpRight, ChevronDown, ChevronUp, GitBranch } from "lucide-react";
import { useCallback, useState } from "react";
import { SearchPassageFollowups } from "./SearchPassageFollowups";
import { PASSAGE_KIND_LABELS } from "./search-workbench-helpers";

export interface SearchPassageCardProps {
  passage: PassageRecord;
  selected?: boolean;
  onSelect?: () => void;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
}

export function SearchPassageCard({
  passage,
  selected = false,
  onSelect,
  onOpenDocument,
}: SearchPassageCardProps) {
  const { token } = theme.useToken();
  const [contextExpanded, setContextExpanded] = useState(false);
  const [contextLoading, setContextLoading] = useState(false);
  const [contextBefore, setContextBefore] = useState<PassageRecord[]>([]);
  const [contextAfter, setContextAfter] = useState<PassageRecord[]>([]);
  const [followupsExpanded, setFollowupsExpanded] = useState(false);
  const [followupsLoading, setFollowupsLoading] = useState(false);
  const [followupsError, setFollowupsError] = useState<unknown>(null);
  const [followups, setFollowups] = useState<PassageFollowupCandidate[]>([]);

  const sample = useComparisonSample(passage);
  const recordsLabel = sample ? "相关记录" : "后续记录";
  const matchLabel = passage.match_mode === "scattered" ? "分散" : "同段";
  const dateLabel = passage.event_date ?? "日期未知";
  const kindLabel = PASSAGE_KIND_LABELS[passage.passage_kind];

  const handleToggleContext = async () => {
    if (contextExpanded) {
      setContextExpanded(false);
      return;
    }
    setContextExpanded(true);
    if (contextBefore.length > 0 || contextAfter.length > 0) return;
    setContextLoading(true);
    try {
      const ctx = await passagesApiClient.getPassageContext(passage.passage_id, {
        before: 1,
        after: 1,
      });
      setContextBefore(ctx.before);
      setContextAfter(ctx.after);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载上下文失败");
    } finally {
      setContextLoading(false);
    }
  };

  const loadFollowups = useCallback(async () => {
    setFollowupsLoading(true);
    setFollowupsError(null);
    try {
      const res = await passagesApiClient.getPassageFollowups(passage.passage_id);
      setFollowups(res.items);
    } catch (err) {
      setFollowupsError(err);
    } finally {
      setFollowupsLoading(false);
    }
  }, [passage.passage_id]);

  const handleToggleFollowups = async () => {
    if (followupsExpanded) {
      setFollowupsExpanded(false);
      return;
    }
    setFollowupsExpanded(true);
    await loadFollowups();
  };

  return (
    <article
      className="rounded-[10px] p-4 transition-colors duration-150"
      style={{
        background: selected ? token.colorPrimaryBg : token.colorBgContainer,
        border: `1px solid ${selected ? token.colorPrimaryBorder : token.colorBorderSecondary}`,
      }}
      data-testid={`search-passage-card-${passage.passage_id}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onOpenDocument(passage.document_id, passage.start_line);
            }}
            className="inline-flex min-w-0 cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-left font-medium hover:underline"
            style={{ color: token.colorText }}
            data-testid={`passage-doc-jump-${passage.passage_id}`}
          >
            <span className="truncate">{passage.document_title || passage.relative_path}</span>
            <ArrowUpRight aria-hidden="true" />
          </button>
          <span className="micro tabular-nums" style={{ color: token.colorTextTertiary }}>
            L{passage.start_line}
          </span>
          {passage.pii_tagged ? <PiiBadge /> : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <span
            className="micro rounded px-1.5 py-0.5 font-medium"
            style={{
              background:
                passage.match_mode === "scattered"
                  ? token.colorFillQuaternary
                  : token.colorFillSecondary,
              color:
                passage.match_mode === "scattered" ? token.colorTextSecondary : token.colorText,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
            data-testid={`passage-match-mode-${passage.passage_id}`}
          >
            {matchLabel}
          </span>
          {passage.matched_alias ? (
            <span
              className="micro rounded px-1.5 py-0.5"
              style={{
                background: token.colorFillQuaternary,
                color: token.colorTextSecondary,
                border: `1px dashed ${token.colorBorder}`,
              }}
              data-testid={`passage-matched-alias-${passage.passage_id}`}
            >
              别名：{passage.matched_alias}
            </span>
          ) : null}
          <span
            className="micro rounded px-1.5 py-0.5"
            style={{
              background: token.colorFillQuaternary,
              color: token.colorTextTertiary,
            }}
          >
            {kindLabel}
          </span>
          <span className="micro tabular-nums" style={{ color: token.colorTextTertiary }}>
            {dateLabel}
          </span>
        </div>
      </div>

      {contextExpanded && contextLoading ? (
        <div className="flex justify-center py-3">
          <Spin size="small" />
        </div>
      ) : null}

      {contextExpanded && contextBefore.length > 0 ? (
        <div
          className="mt-3 space-y-1 rounded-[6px] px-3 py-2"
          style={{
            background: token.colorFillQuaternary,
            color: token.colorTextTertiary,
          }}
          data-testid={`passage-context-before-${passage.passage_id}`}
        >
          {contextBefore.map((item) => (
            <div key={item.passage_id} className="micro">
              {item.content}
            </div>
          ))}
        </div>
      ) : null}

      <button
        type="button"
        onClick={() => {
          if (window.getSelection()?.toString()) return;
          onSelect?.();
        }}
        id={selected && sample ? "comparison-selected-passage" : undefined}
        aria-pressed={selected}
        className="mt-2.5 block w-full cursor-pointer select-text border-0 bg-transparent p-0 text-left"
        data-testid={`passage-select-${passage.passage_id}`}
      >
        <Typography.Paragraph className="m-0" style={{ color: token.colorText }}>
          {passage.content}
        </Typography.Paragraph>
      </button>

      {contextExpanded && contextAfter.length > 0 ? (
        <div
          className="mt-2 space-y-1 rounded-[6px] px-3 py-2"
          style={{
            background: token.colorFillQuaternary,
            color: token.colorTextTertiary,
          }}
          data-testid={`passage-context-after-${passage.passage_id}`}
        >
          {contextAfter.map((item) => (
            <div key={item.passage_id} className="micro">
              {item.content}
            </div>
          ))}
        </div>
      ) : null}

      <div
        className="mt-3 flex flex-wrap items-center justify-between gap-2 pt-2.5"
        style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Tooltip
            title={contextExpanded ? "收起上下文" : "展开上下文"}
            trigger={["hover", "focus"]}
          >
            <Button
              size="small"
              type="text"
              icon={contextExpanded ? <ChevronUp /> : <ChevronDown />}
              aria-label={contextExpanded ? "收起上下文" : "展开上下文"}
              onClick={(event) => {
                event.stopPropagation();
                void handleToggleContext();
              }}
              data-testid={`passage-expand-context-${passage.passage_id}`}
            />
          </Tooltip>

          <Button
            size="small"
            type="text"
            icon={<GitBranch />}
            onClick={(event) => {
              event.stopPropagation();
              void handleToggleFollowups();
            }}
            data-testid={`passage-toggle-followups-${passage.passage_id}`}
          >
            {followupsExpanded
              ? `收起${recordsLabel}`
              : `${recordsLabel} ${passage.followup_count ?? followups.length}`}
          </Button>
        </div>
      </div>

      {followupsExpanded ? (
        <SearchPassageFollowups
          basePassage={passage}
          loading={followupsLoading}
          error={followupsError}
          items={followups}
          onRetry={() => void loadFollowups()}
          onOpenDocument={onOpenDocument}
        />
      ) : null}
    </article>
  );
}
