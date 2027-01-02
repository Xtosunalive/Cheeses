import { Button, theme } from "antd";
import { BookmarkPlus, ChevronDown, ChevronUp, GitBranch } from "lucide-react";

export interface SearchPassageFooterActionsProps {
  passageId: string;
  contextExpanded: boolean;
  followupsExpanded: boolean;
  followupCount: number;
  onToggleContext: () => void;
  onToggleFollowups: () => void;
  onCapturePassage?: () => void;
}

export function SearchPassageFooterActions({
  passageId,
  contextExpanded,
  followupsExpanded,
  followupCount,
  onToggleContext,
  onToggleFollowups,
  onCapturePassage,
}: SearchPassageFooterActionsProps) {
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

      {onCapturePassage ? (
        <Button
          size="small"
          icon={<BookmarkPlus aria-hidden="true" />}
          onClick={(event) => {
            event.stopPropagation();
            onCapturePassage();
          }}
          data-testid={`btn-capture-concept-${passageId}`}
        >
          存为概念
        </Button>
      ) : null}
    </div>
  );
}
