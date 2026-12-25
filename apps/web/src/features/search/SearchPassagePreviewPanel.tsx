import { ObsidianFileActions, SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { PiiBadge } from "@/components/shell/StatusBadge";
import {
  DocumentDomainsSection,
  DocumentFrontmatterSection,
  OriginalComparison,
} from "@/features/sources";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { DocumentDetailResponse, PassageRecord } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Spin, Tag, Tooltip, Typography, theme } from "antd";
import { ArrowUpRight, X } from "lucide-react";
import { PassageSummaryCollapse } from "./PassageSummaryCollapse";
import { PASSAGE_KIND_LABELS } from "./search-workbench-helpers";

export interface SearchPassagePreviewPanelProps {
  passage: PassageRecord;
  /** v3.7 W5：出处返回态——对照原句折叠直接展开（返回可接着看原结果）。 */
  expandComparisonQuotes?: boolean;
  /** v3.7 W5：对照原文出处跳转（包装记忆返回标记后再走常规打开）。 */
  onOpenComparisonTarget?: (documentId: string, lineNo?: number) => void;
  libraryName?: string;
  onClose?: () => void;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
  onOpenConcept?: (conceptId: string) => void;
  onOpenPendingConcept?: (pendingKey: string) => void;
  onOpenZone?: (zoneId: string) => void;
}

function PassagePreviewHeader({
  passage,
  lineRange,
  onOpenDocument,
  onClose,
}: {
  passage: PassageRecord;
  lineRange: string;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
  onClose?: () => void;
}) {
  const { token } = theme.useToken();
  return (
    <div
      className="flex items-start justify-between gap-2 pb-2.5"
      style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
    >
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
  );
}

function PassageMetaSection({ passage }: { passage: PassageRecord }) {
  const { token } = theme.useToken();
  const anchorTags = [
    ...passage.anchors.codes,
    ...passage.anchors.versions,
    ...passage.anchors.tags,
    ...passage.anchors.wikilinks,
  ];
  const matchLabel = passage.match_mode === "scattered" ? "分散" : "同段";

  return (
    <SidePanelSection title="原段元信息" variant="flush">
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
  );
}

function PassageDocumentDetails({
  detail,
  onOpenConcept,
  onOpenPendingConcept,
  onOpenZone,
}: {
  detail: DocumentDetailResponse;
  onOpenConcept?: (conceptId: string) => void;
  onOpenPendingConcept?: (pendingKey: string) => void;
  onOpenZone?: (zoneId: string) => void;
}) {
  const { token } = theme.useToken();
  const sourceTags = detail.source_tags ?? [];
  const mentionedConcepts = detail.mentioned_concepts ?? [];

  return (
    <>
      <DocumentFrontmatterSection contentMarkdown={detail.content_markdown} />

      <DocumentDomainsSection
        resolvedDomains={detail.resolved_domains}
        onOpenZone={onOpenZone}
        readOnly
        variant="flush"
      />

      {sourceTags.length > 0 ? (
        <SidePanelSection title="原文标签" count={sourceTags.length} variant="flush">
          <div className="flex flex-wrap gap-1.5" data-testid="passage-preview-source-tags">
            {sourceTags.map((tag) => (
              <Tag key={tag} style={{ marginInlineEnd: 0 }}>
                #{tag}
              </Tag>
            ))}
          </div>
        </SidePanelSection>
      ) : null}

      <SidePanelSection title="本文概念" count={mentionedConcepts.length} variant="flush">
        <div data-testid="passage-preview-mentioned-concepts" className="space-y-1.5">
          {mentionedConcepts.length === 0 ? (
            <Typography.Text type="secondary" className="block">
              本文暂未发现关联或待确认概念
            </Typography.Text>
          ) : (
            mentionedConcepts.map((item) => {
              const key =
                item.kind === "certified"
                  ? `c-${item.id ?? item.name}`
                  : `p-${item.pending_key ?? item.name}`;
              const canOpenCertified = item.kind === "certified" && item.id && onOpenConcept;
              const canOpenPending =
                item.kind === "pending" && item.pending_key && onOpenPendingConcept;
              const handleClick = canOpenCertified
                ? () => onOpenConcept(item.id!)
                : canOpenPending
                  ? () => onOpenPendingConcept(item.pending_key!)
                  : undefined;
              return (
                <div key={key} className="flex items-center justify-between gap-2">
                  {handleClick ? (
                    <button
                      type="button"
                      onClick={handleClick}
                      className="min-w-0 flex-1 cursor-pointer truncate border-0 bg-transparent p-0 text-left hover:underline"
                      style={{ color: token.colorText }}
                    >
                      {item.name}
                    </button>
                  ) : (
                    <span className="min-w-0 flex-1 truncate" style={{ color: token.colorText }}>
                      {item.name}
                    </span>
                  )}
                  {item.kind === "pending" ? (
                    <Tag style={{ marginInlineEnd: 0 }}>待确认</Tag>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
      </SidePanelSection>
    </>
  );
}

/**
 * 搜索页右侧「所在文档信息」只读预览栏：
 * - 左侧原段卡已承担正文、展开上下文与后续记录，右栏不再重复，统一复用数据源文档侧栏的只读信息
 *   （Obsidian 快捷操作、文档属性 Frontmatter、所属知识域、原文标签、本文概念）。
 */
export function SearchPassagePreviewPanel({
  passage,
  expandComparisonQuotes,
  onOpenComparisonTarget,
  libraryName,
  onClose,
  onOpenDocument,
  onOpenConcept,
  onOpenPendingConcept,
  onOpenZone,
}: SearchPassagePreviewPanelProps) {
  const detailQuery = useQuery({
    queryKey: queryKeys.documentDetail(passage.document_id),
    queryFn: () => apiClient.getDocumentDetail(passage.document_id),
  });

  const lineRange =
    passage.end_line > passage.start_line
      ? `L${passage.start_line}–L${passage.end_line}`
      : `L${passage.start_line}`;
  const detail = detailQuery.data ?? null;

  return (
    <SidePanel ariaLabel="原段所在文档信息预览">
      <div data-testid="passage-preview-panel">
        <PassagePreviewHeader
          passage={passage}
          lineRange={lineRange}
          onOpenDocument={onOpenDocument}
          onClose={onClose}
        />

        <PassageMetaSection passage={passage} />

        <SidePanelSection variant="flush" testId="passage-preview-summary">
          <PassageSummaryCollapse
            key={passage.passage_id}
            passageId={passage.passage_id}
            onOpenDocument={onOpenDocument}
          />
        </SidePanelSection>

        {libraryName ? (
          <SidePanelSection variant="flush">
            <div className="flex flex-wrap items-center gap-1.5">
              <ObsidianFileActions libraryName={libraryName} relativePath={passage.relative_path} />
            </div>
          </SidePanelSection>
        ) : null}

        {/*
          v3.7 W5（UI-R21-01）：原段元信息与 Obsidian 操作之后的「对照原文」。
          零组按签收样稿呈现真空态；回源复核失败在原处提示；切对象随 key 丢弃旧内容。
        */}
        <OriginalComparison
          documentId={passage.document_id}
          path={passage.relative_path}
          passage={passage}
          expandQuotes={expandComparisonQuotes}
          onOpenDocument={onOpenComparisonTarget ?? onOpenDocument}
          onJumpCurrentLine={undefined}
        />

        {detailQuery.isLoading ? (
          <div className="flex justify-center py-6">
            <Spin size="small" />
          </div>
        ) : detailQuery.isError ? (
          <SidePanelSection variant="flush">
            <Alert
              type="error"
              showIcon
              title="加载所在文档信息失败"
              action={
                <Button size="small" onClick={() => void detailQuery.refetch()}>
                  重试
                </Button>
              }
            />
          </SidePanelSection>
        ) : detail ? (
          <PassageDocumentDetails
            detail={detail}
            onOpenConcept={onOpenConcept}
            onOpenPendingConcept={onOpenPendingConcept}
            onOpenZone={onOpenZone}
          />
        ) : null}
      </div>
    </SidePanel>
  );
}
