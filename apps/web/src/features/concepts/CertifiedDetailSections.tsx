import { formatLocatorLabel } from "@/lib/obsidian";
import {
  ArrowRightOutlined,
  DeleteOutlined,
  FileTextOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import type { ConceptRelationView, EvidenceWithStatus, FormatError } from "@cheeses/shared";
import { Alert, Button, Card, Tag, theme } from "antd";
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
            <div className="t-12 grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div>
                <span style={mutedStyle}>文件：</span>
                <span className="font-mono" data-testid="format-error-file">
                  {formatError.file}
                </span>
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
            <p className="t-12 m-0" data-testid="format-error-message">
              {formatError.message}
            </p>
            <p className="t-12 m-0" style={{ color: token.colorTextSecondary }}>
              请在 Obsidian 中修复上述错误后，点击顶栏「扫描目录」重新加载。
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
          <div className="t-12 px-3 py-2.5" style={{ ...tileStyle, ...mutedStyle }}>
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
                  <div className="t-12 flex flex-wrap items-center gap-1.5">
                    {rel.direction === "outgoing" ? (
                      <>
                        <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                          {rel.relation_display_name}
                        </Tag>
                        <ArrowRightOutlined
                          className="text-[11px]"
                          style={mutedStyle}
                          aria-hidden="true"
                        />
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
                        <ArrowRightOutlined
                          className="text-[11px]"
                          style={mutedStyle}
                          aria-hidden="true"
                        />
                        <span style={{ color: token.colorTextSecondary }}>当前概念</span>
                      </>
                    )}
                  </div>
                  <p className="t-12 m-0" style={{ color: token.colorTextSecondary }}>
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

export function EvidenceSection({
  evidence,
  allSourcesRemoved,
  onOpenDocument,
  extraContent,
}: {
  evidence: EvidenceWithStatus[];
  allSourcesRemoved: boolean;
  onOpenDocument?: (documentId: string) => void;
  /** Renders below the evidence list inside the same frame (FTS5 wakeup panel). */
  extraContent?: ReactNode;
}) {
  const { token } = theme.useToken();
  const tileStyle = useDetailTileStyle();
  const mutedStyle = { color: token.colorTextTertiary };

  return (
    <div data-testid="concept-evidence-section">
      <Card size="small" title="来源证据">
        <div className="space-y-2.5">
          {allSourcesRemoved && evidence.length > 0 ? (
            <div data-testid="all-sources-removed-notice">
              <Alert type="warning" showIcon title="已无来源文档，保留为独立概念" />
            </div>
          ) : null}

          {evidence.length === 0 ? (
            <div
              className="t-12 px-3 py-2.5"
              style={{ ...tileStyle, color: token.colorTextTertiary }}
            >
              暂无关联来源文档（手动新建概念）
            </div>
          ) : (
            <div className="space-y-2">
              {evidence.map((ev, index) => (
                <div
                  key={`${ev.document_id}-${ev.locator}-${index}`}
                  className="space-y-1.5 p-3"
                  style={tileStyle}
                  data-testid="concept-evidence-item"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div
                      className="t-12 flex flex-wrap items-center gap-2"
                      style={{ color: token.colorTextSecondary }}
                    >
                      <FileTextOutlined style={mutedStyle} />
                      <span className="font-mono">{ev.relative_path}</span>
                      <span style={mutedStyle}>{formatLocatorLabel(ev.locator)}</span>
                      {!ev.source_exists ? (
                        <Tag data-testid="evidence-source-removed" style={{ marginInlineEnd: 0 }}>
                          原文件已移除
                        </Tag>
                      ) : ev.source_status === "drifted" ? (
                        <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                          原文有改动
                        </Tag>
                      ) : null}
                    </div>

                    {ev.source_exists && onOpenDocument ? (
                      <Button
                        type="text"
                        size="small"
                        onClick={() => onOpenDocument(ev.document_id)}
                      >
                        查看原文文档
                      </Button>
                    ) : null}
                  </div>
                  <p className="t-14 m-0" style={{ color: token.colorText }}>
                    {ev.excerpt}
                  </p>
                </div>
              ))}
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
          <span className="t-12" style={{ color: token.colorTextTertiary }}>
            只读预览，长文请点右侧前往 Obsidian 编辑
          </span>
        }
      >
        {markdown.trim() ? (
          <pre
            className="t-14 m-0 whitespace-pre-wrap break-words p-3.5 font-sans"
            style={{ ...tileStyle, color: token.colorTextSecondary }}
          >
            {markdown}
          </pre>
        ) : (
          <div
            className="t-12 px-3 py-2.5"
            style={{ ...tileStyle, color: token.colorTextTertiary }}
          >
            暂无自由正文内容
          </div>
        )}
      </Card>
    </div>
  );
}
