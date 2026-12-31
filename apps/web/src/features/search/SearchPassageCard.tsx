import { PiiBadge } from "@/components/shell/StatusBadge";
import { passagesApiClient } from "@/lib/api-client-passages";
import { toast } from "@/lib/toast";
import type { PassageFollowupCandidate, PassageRecord } from "@cheeses/shared";
import { Button, Spin, Typography, theme } from "antd";
import { ArrowUpRight, ChevronDown, ChevronUp, GitBranch } from "lucide-react";
import { useCallback, useState } from "react";
import { PassageSummaryCollapse } from "./PassageSummaryCollapse";
import { SearchPassageFollowups } from "./SearchPassageFollowups";
import { PASSAGE_KIND_LABELS, isPassageContentCollapsible } from "./search-workbench-helpers";

export interface SearchPassageCardProps {
  passage: PassageRecord;
  selected?: boolean;
  onSelect?: () => void;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
}

function PassageCardHeader({
  passage,
  onOpenDocument,
}: {
  passage: PassageRecord;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
}) {
  const { token } = theme.useToken();
  const matchLabel = passage.match_mode === "scattered" ? "分散" : "同段";
  const dateLabel = passage.event_date ?? "日期未知";
  const kindLabel = PASSAGE_KIND_LABELS[passage.passage_kind];

  return (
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
        {passage.recall_source ? (
          <span
            className="micro rounded px-1.5 py-0.5 font-medium"
            style={{
              background: token.colorBgContainer,
              color: token.colorTextSecondary,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
            data-testid={`passage-recall-source-${passage.passage_id}`}
          >
            {passage.recall_source === "semantic" ? "语义补全" : "精准匹配"}
          </span>
        ) : null}
        <span
          className="micro rounded px-1.5 py-0.5 font-medium"
          style={{
            background: token.colorFillQuaternary,
            color: passage.match_mode === "scattered" ? token.colorTextSecondary : token.colorText,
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
              background: token.colorBgContainer,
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
            background: token.colorBgContainer,
            color: token.colorTextTertiary,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          {kindLabel}
        </span>
        <span className="micro tabular-nums" style={{ color: token.colorTextTertiary }}>
          {dateLabel}
        </span>
      </div>
    </div>
  );
}

function PassageContextSnippet({
  passageId,
  position,
  items,
}: {
  passageId: string;
  position: "before" | "after";
  items: readonly PassageRecord[];
}) {
  const { token } = theme.useToken();
  if (items.length === 0) return null;
  return (
    <div
      className={
        position === "before"
          ? "mt-3 space-y-1 rounded-[6px] px-3 py-2"
          : "mt-2 space-y-1 rounded-[6px] px-3 py-2"
      }
      style={{
        background: token.colorFillQuaternary,
        color: token.colorTextTertiary,
      }}
      data-testid={`passage-context-${position}-${passageId}`}
    >
      {items.map((item) => (
        <div key={item.passage_id} className="micro">
          {item.content}
        </div>
      ))}
    </div>
  );
}

function PassageFooterActions({
  passageId,
  contextExpanded,
  followupsExpanded,
  followupCount,
  onToggleContext,
  onToggleFollowups,
}: {
  passageId: string;
  contextExpanded: boolean;
  followupsExpanded: boolean;
  followupCount: number;
  onToggleContext: () => void;
  onToggleFollowups: () => void;
}) {
  const { token } = theme.useToken();
  return (
    <div
      className="mt-3 flex flex-wrap items-center justify-between gap-2 pt-2.5"
      style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="small"
          type="text"
          aria-expanded={contextExpanded}
          aria-label={contextExpanded ? "收起上下文" : "展开上下文"}
          onClick={(event) => {
            event.stopPropagation();
            onToggleContext();
          }}
          data-testid={`passage-expand-context-${passageId}`}
        >
          <span className="inline-flex items-center gap-1">
            <span>上下文</span>
            {contextExpanded ? (
              <ChevronUp aria-hidden="true" />
            ) : (
              <ChevronDown aria-hidden="true" />
            )}
          </span>
        </Button>

        <Button
          size="small"
          type="text"
          icon={<GitBranch />}
          aria-expanded={followupsExpanded}
          aria-label={followupsExpanded ? "收起相关记录" : "展开相关记录"}
          onClick={(event) => {
            event.stopPropagation();
            onToggleFollowups();
          }}
          data-testid={`passage-toggle-followups-${passageId}`}
        >
          <span className="inline-flex items-center gap-1">
            <span>{`相关记录 ${followupCount}`}</span>
            {followupsExpanded ? (
              <ChevronUp aria-hidden="true" />
            ) : (
              <ChevronDown aria-hidden="true" />
            )}
          </span>
        </Button>
      </div>
    </div>
  );
}

export function SearchPassageCard({
  passage,
  selected = false,
  onSelect,
  onOpenDocument,
}: SearchPassageCardProps) {
  const { token } = theme.useToken();
  const [contentExpanded, setContentExpanded] = useState(false);
  const [contextExpanded, setContextExpanded] = useState(false);
  const [contextLoading, setContextLoading] = useState(false);
  const [contextBefore, setContextBefore] = useState<PassageRecord[]>([]);
  const [contextAfter, setContextAfter] = useState<PassageRecord[]>([]);
  const [followupsExpanded, setFollowupsExpanded] = useState(false);
  const [followupsLoading, setFollowupsLoading] = useState(false);
  const [followupsError, setFollowupsError] = useState<unknown>(null);
  const [followups, setFollowups] = useState<PassageFollowupCandidate[]>([]);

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

  const isCollapsible = isPassageContentCollapsible(passage.content);
  const isCollapsed = isCollapsible && !contentExpanded;

  return (
    <article
      className="rounded-[10px] p-4 transition-colors duration-150"
      style={{
        background: selected ? token.colorFillQuaternary : token.colorBgContainer,
        border: `1px solid ${selected ? token.colorBorder : token.colorBorderSecondary}`,
      }}
      data-testid={`search-passage-card-${passage.passage_id}`}
    >
      <PassageCardHeader passage={passage} onOpenDocument={onOpenDocument} />

      {contextExpanded && contextLoading ? (
        <div className="flex justify-center py-3">
          <Spin size="small" />
        </div>
      ) : null}

      {contextExpanded ? (
        <PassageContextSnippet
          passageId={passage.passage_id}
          position="before"
          items={contextBefore}
        />
      ) : null}

      <button
        type="button"
        onClick={() => {
          if (window.getSelection()?.toString()) return;
          onSelect?.();
        }}
        aria-pressed={selected}
        className="mt-2.5 block w-full cursor-pointer select-text border-0 bg-transparent p-0 text-left"
        data-testid={`passage-select-${passage.passage_id}`}
      >
        <Typography.Paragraph
          className={
            isCollapsed ? "m-0 whitespace-pre-wrap line-clamp-8" : "m-0 whitespace-pre-wrap"
          }
          data-collapsed={isCollapsed ? "true" : "false"}
          style={{ color: token.colorText }}
        >
          {passage.content}
        </Typography.Paragraph>
      </button>

      {isCollapsible ? (
        <div className="mt-1">
          <Button
            size="small"
            type="text"
            className="micro h-auto px-0 py-0.5"
            style={{ color: token.colorTextSecondary }}
            aria-expanded={contentExpanded}
            onClick={(event) => {
              event.stopPropagation();
              setContentExpanded((prev) => !prev);
            }}
            data-testid={`passage-toggle-content-${passage.passage_id}`}
          >
            {contentExpanded ? "收起" : "展开全文"}
          </Button>
        </div>
      ) : null}

      {contextExpanded ? (
        <PassageContextSnippet
          passageId={passage.passage_id}
          position="after"
          items={contextAfter}
        />
      ) : null}

      <PassageFooterActions
        passageId={passage.passage_id}
        contextExpanded={contextExpanded}
        followupsExpanded={followupsExpanded}
        followupCount={passage.followup_count ?? followups.length}
        onToggleContext={() => void handleToggleContext()}
        onToggleFollowups={() => void handleToggleFollowups()}
      />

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

      <PassageSummaryCollapse
        key={passage.passage_id}
        passageId={passage.passage_id}
        onOpenDocument={onOpenDocument}
      />
    </article>
  );
}
