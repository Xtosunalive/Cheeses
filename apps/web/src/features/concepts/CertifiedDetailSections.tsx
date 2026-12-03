import { formatLocatorLabel } from "@/lib/obsidian";
import {
  ArrowRightOutlined,
  DeleteOutlined,
  FileTextOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import type {
  ConceptRelationView,
  EvidenceDocumentGroup,
  EvidenceWithStatus,
  FormatError,
} from "@cheeses/shared";
import { Alert, Button, Card, Collapse, Tag, theme } from "antd";
import type { CSSProperties, ReactNode } from "react";

/** Shared inset tile styling for empty/detail boxes (independent rounded frame rule, ADR-037). */
export function useDetailTileStyle(): CSSProperties {
  const { token } = theme.useToken();
  return {
    background: token.colorFillQuaternary,
    border: `1px solid ${token.colorBorderSecondary}`,
    borderRadius: 6,
  };
}

export function FormatErrorBanner({ formatError }: { formatError: FormatError }) {
  const { token } = theme.useToken();
  const mutedStyle = { color: token.colorTextTertiary };

  return (
    <div data-testid="format-error-banner">
      <Alert
        type="error"
        showIcon
        title="概念页格式异常（已切换为只读保护）"
        description={
          <div className="space-y-1.5 pt-1">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div>
                <span style={mutedStyle}>文件：</span>
                <span data-testid="format-error-file">{formatError.file}</span>
              </div>
              {formatError.line ? (
                <div>
                  <span style={mutedStyle}>行号：</span>
                  <span className="font-medium tabular-nums" data-testid="format-error-line">
                    L{formatError.line}
                  </span>
                </div>
              ) : null}
              {formatError.field ? (
                <div>
                  <span style={mutedStyle}>字段：</span>
                  <span className="font-mono font-medium" data-testid="format-error-field">
                    {formatError.field}
                  </span>
                </div>
              ) : null}
            </div>
            <p className="m-0" data-testid="format-error-message">
              {formatError.message}
            </p>
            <p className="m-0" style={{ color: token.colorTextSecondary }}>
              请在 Obsidian 中修复上述错误后，通过同步胶囊「立即校准」重新加载。
            </p>
          </div>
        }
      />
    </div>
  );
}

export function RelationsSection({
  relations,
  disabled,
  deletePending,
  onOpenConcept,
  onDeleteRelation,
  onOpenCreateRelation,
}: {
  relations: ConceptRelationView[];
  disabled?: boolean;
  deletePending: boolean;
  onOpenConcept: (conceptId: string) => void;
  onDeleteRelation: (relationId: string) => void;
  onOpenCreateRelation: () => void;
}) {
  const { token } = theme.useToken();
  const tileStyle = useDetailTileStyle();
  const mutedStyle = { color: token.colorTextTertiary };
  const peerLinkStyle = {
    color: token.colorText,
  } as CSSProperties;

  return (
    <div data-testid="concept-relations-section">
      <Card
        size="small"
        title="关联关系"
        extra={
          <Button
            size="small"
            icon={<PlusOutlined />}
            onClick={onOpenCreateRelation}
            disabled={disabled}
            data-testid="btn-open-create-relation"
          >
            新建关系
          </Button>
        }
      >
        {relations.length === 0 ? (
          <div className="px-3 py-2.5" style={{ ...tileStyle, ...mutedStyle }}>
            暂无关联关系（仅在已确认概念之间人工建立）
          </div>
        ) : (
          <div className="space-y-2">
            {relations.map((rel) => (
              <div
                key={rel.id}
                className="flex items-start justify-between gap-3 px-3 py-2.5"
                style={tileStyle}
                data-testid="concept-relation-item"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {rel.direction === "outgoing" ? (
                      <>
                        <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                          {rel.relation_display_name}
                        </Tag>
                        <ArrowRightOutlined style={mutedStyle} aria-hidden="true" />
                        <button
                          type="button"
                          onClick={() => onOpenConcept(rel.peer_id)}
                          className="cursor-pointer border-0 bg-transparent p-0 font-medium hover:underline"
                          style={peerLinkStyle}
                        >
                          {rel.peer_name}
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => onOpenConcept(rel.peer_id)}
                          className="cursor-pointer border-0 bg-transparent p-0 font-medium hover:underline"
                          style={peerLinkStyle}
                        >
                          {rel.peer_name}
                        </button>
                        <Tag style={{ marginInlineEnd: 0 }}>{rel.relation_display_name}</Tag>
                        <ArrowRightOutlined style={mutedStyle} aria-hidden="true" />
                        <span style={{ color: token.colorTextSecondary }}>当前概念</span>
                      </>
                    )}
                  </div>
                  <p className="m-0" style={{ color: token.colorTextSecondary }}>
                    依据：{rel.rationale}
                  </p>
                </div>

                <Button
                  type="text"
                  size="small"
                  icon={<DeleteOutlined />}
                  onClick={() => onDeleteRelation(rel.id)}
                  disabled={disabled || deletePending}
                  aria-label="删除关系"
                  data-testid="btn-delete-relation"
                >
                  删
                </Button>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

function parseEvidenceLineNo(locator: string): number | undefined {
  const match = /^L?(\d+)$/i.exec(locator.trim());
  if (!match?.[1]) return undefined;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function buildFallbackEvidenceGroups(
  evidence: readonly EvidenceWithStatus[],
): EvidenceDocumentGroup[] {
  const byDoc = new Map<string, EvidenceDocumentGroup>();
  for (const ev of evidence) {
    let group = byDoc.get(ev.document_id);
    if (!group) {
      group = {
        document_id: ev.document_id,
        relative_path: ev.relative_path,
        source_exists: ev.source_exists,
        ...(ev.source_status ? { source_status: ev.source_status } : {}),
        items: [],
      };
      byDoc.set(ev.document_id, group);
    }
    group.items.push(ev);
  }
  const groups = [...byDoc.values()];
  for (const group of groups) {
    group.items.sort(
      (a, b) =>
        (parseEvidenceLineNo(a.locator) ?? Number.MAX_SAFE_INTEGER) -
        (parseEvidenceLineNo(b.locator) ?? Number.MAX_SAFE_INTEGER),
    );
  }
  return groups;
}

export function EvidenceSection({
  evidence,
  evidenceByDocument,
  allSourcesRemoved,
  onOpenDocument,
  extraContent,
  titleExtra,
}: {
  evidence: EvidenceWithStatus[];
  evidenceByDocument?: EvidenceDocumentGroup[];
  allSourcesRemoved: boolean;
  onOpenDocument?: (documentId: string, lineNo?: number) => void;
  /** Renders below the evidence list inside the same frame (FTS5 wakeup panel). */
  extraContent?: ReactNode;
  titleExtra?: ReactNode;
}) {
  const { token } = theme.useToken();
  const tileStyle = useDetailTileStyle();
  const mutedStyle = { color: token.colorTextTertiary };
  const groups =
    evidenceByDocument && evidenceByDocument.length > 0
      ? evidenceByDocument
      : buildFallbackEvidenceGroups(evidence);

  // 4A：文档数 ≤ 3 默认全部展开，> 3 默认展开前 2 篇，避免出处跨多文时页面过长。
  const defaultActiveKeys =
    groups.length <= 3
      ? groups.map((g) => g.document_id)
      : groups.slice(0, 2).map((g) => g.document_id);

  return (
    <div data-testid="concept-evidence-section">
      <Card
        size="small"
        title={
          <span className="inline-flex items-center gap-1.5">
            <span>来源证据</span>
            {groups.length > 0 ? (
              <span className="font-normal tabular-nums" style={mutedStyle}>
                （{groups.length} 篇，共 {evidence.length} 处）
              </span>
            ) : null}
          </span>
        }
        extra={titleExtra}
      >
        <div className="space-y-2.5">
          {allSourcesRemoved && evidence.length > 0 ? (
            <div data-testid="all-sources-removed-notice">
              <Alert type="warning" showIcon title="已无来源文档，保留为独立概念" />
            </div>
          ) : null}

          {groups.length === 0 ? (
            <div className="px-3 py-2.5" style={{ ...tileStyle, color: token.colorTextTertiary }}>
              暂无关联来源文档（手动新建概念）
            </div>
          ) : (
            <div data-testid="evidence-document-groups">
              <Collapse
                key={groups.map((g) => g.document_id).join("|")}
                size="small"
                defaultActiveKey={defaultActiveKeys}
                items={groups.map((group) => ({
                  key: group.document_id,
                  label: (
                    <div
                      className="flex min-w-0 flex-wrap items-center gap-2"
                      data-testid="evidence-document-group"
                      data-document-path={group.relative_path}
                    >
                      <FileTextOutlined className="shrink-0" style={mutedStyle} />
                      <span
                        className="min-w-0 truncate font-medium"
                        style={{ color: token.colorText }}
                      >
                        {group.relative_path}
                      </span>
                      <span className="shrink-0 tabular-nums" style={mutedStyle}>
                        {group.items.length} 处
                      </span>
                      {!group.source_exists ? (
                        <Tag data-testid="evidence-source-removed" style={{ marginInlineEnd: 0 }}>
                          原文件已移除
                        </Tag>
                      ) : group.source_status === "drifted" ? (
                        <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                          原文有改动
                        </Tag>
                      ) : null}
                    </div>
                  ),
                  extra:
                    group.source_exists && onOpenDocument ? (
                      <Button
                        type="link"
                        size="small"
                        onClick={(event) => {
                          event.stopPropagation();
                          const firstLine = group.items[0]
                            ? parseEvidenceLineNo(group.items[0].locator)
                            : undefined;
                          onOpenDocument(group.document_id, firstLine);
                        }}
                        data-testid="btn-open-evidence-document"
                      >
                        打开文档
                      </Button>
                    ) : null,
                  children: (
                    <div className="space-y-1.5">
                      {group.items.map((ev, index) => {
                        const lineNo = parseEvidenceLineNo(ev.locator);
                        const clickable = group.source_exists && Boolean(onOpenDocument);
                        return clickable ? (
                          <button
                            key={`${ev.document_id}-${ev.locator}-${index}`}
                            type="button"
                            onClick={() => onOpenDocument?.(group.document_id, lineNo)}
                            className="flex w-full cursor-pointer items-start gap-2.5 rounded-[6px] border-0 px-2.5 py-2 text-left transition-colors"
                            style={{
                              background: token.colorFillQuaternary,
                              border: `1px solid ${token.colorBorderSecondary}`,
                            }}
                            data-testid="concept-evidence-item"
                            data-locator={ev.locator}
                          >
                            <Tag
                              color="processing"
                              className="shrink-0 font-mono tabular-nums"
                              style={{ marginInlineEnd: 0 }}
                            >
                              {formatLocatorLabel(ev.locator)}
                            </Tag>
                            <span
                              className="min-w-0 flex-1 break-words"
                              style={{ color: token.colorText }}
                            >
                              {ev.excerpt}
                            </span>
                          </button>
                        ) : (
                          <div
                            key={`${ev.document_id}-${ev.locator}-${index}`}
                            className="flex items-start gap-2.5 rounded-[6px] px-2.5 py-2"
                            style={tileStyle}
                            data-testid="concept-evidence-item"
                            data-locator={ev.locator}
                          >
                            <Tag
                              className="shrink-0 font-mono tabular-nums"
                              style={{ marginInlineEnd: 0 }}
                            >
                              {formatLocatorLabel(ev.locator)}
                            </Tag>
                            <span
                              className="min-w-0 flex-1 break-words"
                              style={{ color: token.colorText }}
                            >
                              {ev.excerpt}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ),
                }))}
              />
            </div>
          )}

          {extraContent}
        </div>
      </Card>
    </div>
  );
}

export function FreeBodySection({ markdown }: { markdown: string }) {
  const { token } = theme.useToken();
  const tileStyle = useDetailTileStyle();

  return (
    <div data-testid="free-body-readonly">
      <Card
        size="small"
        title="自由正文区"
        extra={
          <span style={{ color: token.colorTextTertiary }}>
            只读预览，长文请点右侧前往 Obsidian 编辑
          </span>
        }
      >
        {markdown.trim() ? (
          <pre
            className="m-0 whitespace-pre-wrap break-words p-3.5 font-sans"
            style={{ ...tileStyle, color: token.colorTextSecondary }}
          >
            {markdown}
          </pre>
        ) : (
          <div className="px-3 py-2.5" style={{ ...tileStyle, color: token.colorTextTertiary }}>
            暂无自由正文内容
          </div>
        )}
      </Card>
    </div>
  );
}
