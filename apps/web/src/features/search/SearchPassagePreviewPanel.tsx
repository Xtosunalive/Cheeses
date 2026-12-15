import { SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { PiiBadge } from "@/components/shell/StatusBadge";
import { passagesApiClient } from "@/lib/api-client-passages";
import type {
  PassageFollowupCandidate,
  PassageLinkRelationType,
  PassageRecord,
} from "@cheeses/shared";
import { Alert, Button, Spin, Tooltip, Typography, theme } from "antd";
import { ArrowUpRight, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { SearchPassageFollowups } from "./SearchPassageFollowups";
import { PASSAGE_KIND_LABELS } from "./search-workbench-helpers";

export interface SearchPassagePreviewPanelProps {
  passage: PassageRecord;
  onMarkFollowup: (
    sourcePassage: PassageRecord,
    targetPassage: PassageRecord,
    relationType: PassageLinkRelationType,
  ) => Promise<void>;
  onUndoLink: (linkId: string) => Promise<void>;
  onClose?: () => void;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
}

const MAX_CONTEXT_RADIUS = 5;

export function SearchPassagePreviewPanel({
  passage,
  onMarkFollowup,
  onUndoLink,
  onClose,
  onOpenDocument,
}: SearchPassagePreviewPanelProps) {
  const { token } = theme.useToken();
  const [contextRadius, setContextRadius] = useState(1);
  const [contextLoading, setContextLoading] = useState(false);
  const [contextError, setContextError] = useState<unknown>(null);
  const [contextBefore, setContextBefore] = useState<PassageRecord[]>([]);
  const [contextAfter, setContextAfter] = useState<PassageRecord[]>([]);
  const [hasMoreContext, setHasMoreContext] = useState(false);

  const [followupsLoading, setFollowupsLoading] = useState(false);
  const [followupsError, setFollowupsError] = useState<unknown>(null);
  const [followups, setFollowups] = useState<PassageFollowupCandidate[]>([]);

  const loadContext = useCallback(
    async (radius: number) => {
      setContextLoading(true);
      setContextError(null);
      try {
        const probeRadius = Math.min(MAX_CONTEXT_RADIUS, radius + 1);
        const ctx = await passagesApiClient.getPassageContext(passage.passage_id, {
          before: probeRadius,
          after: probeRadius,
        });
        const hasMoreBefore = ctx.before.length > radius;
        const hasMoreAfter = ctx.after.length > radius;
        setContextBefore(ctx.before.slice(-radius));
        setContextAfter(ctx.after.slice(0, radius));
        setHasMoreContext(radius < MAX_CONTEXT_RADIUS && (hasMoreBefore || hasMoreAfter));
      } catch (err) {
        setContextError(err);
      } finally {
        setContextLoading(false);
      }
    },
    [passage.passage_id],
  );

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

  useEffect(() => {
    void loadContext(contextRadius);
  }, [loadContext, contextRadius]);

  useEffect(() => {
    void loadFollowups();
  }, [loadFollowups]);

  const anchorTags = [
    ...passage.anchors.codes,
    ...passage.anchors.versions,
    ...passage.anchors.tags,
    ...passage.anchors.wikilinks,
  ];
  const matchLabel = passage.match_mode === "scattered" ? "分散" : "同段";
  const lineRange =
    passage.end_line > passage.start_line
      ? `L${passage.start_line}–L${passage.end_line}`
      : `L${passage.start_line}`;

  return (
    <SidePanel ariaLabel="原段与所在文档预览">
      <div data-testid="passage-preview-panel">
        <div className="flex items-start justify-between gap-2 px-1 pb-1">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Typography.Title level={5} className="m-0" style={{ color: token.colorText }}>
                {passage.document_title || passage.relative_path}
              </Typography.Title>
              {passage.pii_tagged ? <PiiBadge /> : null}
            </div>
            <div
              className="micro flex flex-wrap items-center gap-2 font-mono"
              style={{ color: token.colorTextTertiary }}
            >
              <span className="truncate">{passage.relative_path}</span>
              <span>{lineRange}</span>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <Tooltip title="打开原文定位" trigger={["hover", "focus"]}>
              <Button
                type="text"
                size="small"
                icon={<ArrowUpRight />}
                aria-label="打开原文定位"
                onClick={() => onOpenDocument(passage.document_id, passage.start_line)}
                data-testid="passage-preview-open-doc"
              />
            </Tooltip>
            {onClose ? (
              <Tooltip title="关闭预览" trigger={["hover", "focus"]}>
                <Button
                  type="text"
                  size="small"
                  icon={<X />}
                  aria-label="关闭预览"
                  onClick={onClose}
                  data-testid="search-preview-close"
                />
              </Tooltip>
            ) : null}
          </div>
        </div>

        <SidePanelSection title="元信息">
          <div className="micro flex flex-wrap items-center gap-1.5">
            <span
              className="rounded px-1.5 py-0.5 tabular-nums"
              style={{
                background: token.colorFillQuaternary,
                color: token.colorTextSecondary,
              }}
            >
              {passage.event_date ?? "日期未知"}
            </span>
            <span
              className="rounded px-1.5 py-0.5"
              style={{
                background: token.colorFillQuaternary,
                color: token.colorTextSecondary,
              }}
            >
              {PASSAGE_KIND_LABELS[passage.passage_kind]}
            </span>
            <span
              className="rounded px-1.5 py-0.5"
              style={{
                background: token.colorFillSecondary,
                color: token.colorText,
              }}
            >
              {matchLabel}
            </span>
            {passage.matched_alias ? (
              <span
                className="rounded px-1.5 py-0.5"
                style={{
                  background: token.colorFillQuaternary,
                  color: token.colorTextSecondary,
                  border: `1px dashed ${token.colorBorder}`,
                }}
                data-testid="passage-preview-matched-alias"
              >
                别名：{passage.matched_alias}
              </span>
            ) : null}
            {anchorTags.map((tag) => (
              <span
                key={tag}
                className="rounded px-1.5 py-0.5 font-mono"
                style={{
                  background: token.colorBgContainer,
                  color: token.colorTextTertiary,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                {tag}
              </span>
            ))}
          </div>
        </SidePanelSection>

        <SidePanelSection title="正文与上下文">
          {contextLoading && contextBefore.length === 0 && contextAfter.length === 0 ? (
            <div className="flex justify-center py-3">
              <Spin size="small" />
            </div>
          ) : contextError ? (
            <Alert
              type="error"
              showIcon
              title="加载上下文失败"
              action={
                <Button size="small" onClick={() => void loadContext(contextRadius)}>
                  重试
                </Button>
              }
            />
          ) : (
            <div className="space-y-2">
              {contextBefore.map((item) => (
                <div
                  key={item.passage_id}
                  className="micro rounded-[6px] px-2.5 py-2"
                  style={{
                    background: token.colorFillQuaternary,
                    color: token.colorTextTertiary,
                  }}
                >
                  {item.content}
                </div>
              ))}

              <div
                className="rounded-[6px] px-3 py-2.5"
                style={{
                  background: token.colorPrimaryBg,
                  border: `1px solid ${token.colorPrimaryBorder}`,
                }}
              >
                <Typography.Paragraph className="m-0" style={{ color: token.colorText }}>
                  {passage.content}
                </Typography.Paragraph>
              </div>

              {contextAfter.map((item) => (
                <div
                  key={item.passage_id}
                  className="micro rounded-[6px] px-2.5 py-2"
                  style={{
                    background: token.colorFillQuaternary,
                    color: token.colorTextTertiary,
                  }}
                >
                  {item.content}
                </div>
              ))}

              {hasMoreContext ? (
                <Button
                  size="small"
                  type="text"
                  loading={contextLoading}
                  onClick={() => setContextRadius((r) => Math.min(MAX_CONTEXT_RADIUS, r + 2))}
                  data-testid="passage-preview-more-context"
                >
                  展开更多上下文
                </Button>
              ) : null}
            </div>
          )}
        </SidePanelSection>

        <SidePanelSection title="后续记录" count={followups.length}>
          <SearchPassageFollowups
            basePassage={passage}
            loading={followupsLoading}
            error={followupsError}
            items={followups}
            onRetry={() => void loadFollowups()}
            onMarkFollowup={async (source, target, kind) => {
              await onMarkFollowup(source, target, kind);
              await loadFollowups();
            }}
            onUndoLink={async (linkId) => {
              await onUndoLink(linkId);
              await loadFollowups();
            }}
            onOpenDocument={onOpenDocument}
          />
        </SidePanelSection>
      </div>
    </SidePanel>
  );
}
