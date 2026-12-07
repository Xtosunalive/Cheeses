import { formatLocatorLabel } from "@/lib/obsidian";
import type {
  ConceptRelationView,
  EvidenceDocumentGroup,
  EvidenceWithStatus,
  FormatError,
} from "@cheeses/shared";
import { Alert, Button, Collapse, Tag, Tooltip, theme } from "antd";
import { ArrowRight, Plus, Trash2 } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { DetailSectionLabel } from "./ConceptDetailReadSections";
import { EvidenceLineRow, parseEvidenceLineNo, useDetailTileStyle } from "./evidence-line";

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
    <section data-testid="concept-relations-section" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <DetailSectionLabel
          label="关联关系"
          meta={relations.length > 0 ? relations.length : undefined}
        />
        <Tooltip title="新建关系" trigger={["hover", "focus"]}>
          <Button
            size="small"
            aria-label="新建关系"
            icon={<Plus />}
            onClick={onOpenCreateRelation}
            disabled={disabled}
            data-testid="btn-open-create-relation"
          />
        </Tooltip>
      </div>
      <div>
        {relations.length === 0 ? (
          <Button
            type="text"
            size="small"
            className="px-0!"
            icon={<Plus />}
            onClick={onOpenCreateRelation}
            disabled={disabled}
            aria-label="建立关联"
            data-testid="btn-create-relation-empty"
          >
            建立关联
          </Button>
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
                        <Tag style={{ marginInlineEnd: 0 }}>{rel.relation_display_name}</Tag>
                        <ArrowRight style={mutedStyle} aria-hidden="true" />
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
                        <ArrowRight style={mutedStyle} aria-hidden="true" />
                        <span style={{ color: token.colorTextSecondary }}>当前概念</span>
                      </>
                    )}
                  </div>
                  <p className="m-0" style={{ color: token.colorTextSecondary }}>
                    依据：{rel.rationale}
                  </p>
                </div>

                <Tooltip title="删除关系" trigger={["hover", "focus"]}>
                  <Button
                    type="text"
                    size="small"
                    icon={<Trash2 />}
                    onClick={() => onDeleteRelation(rel.id)}
                    disabled={disabled || deletePending}
                    aria-label="删除关系"
                    data-testid="btn-delete-relation"
                  />
                </Tooltip>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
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
        relative_path: ev.can_open_source === false ? "" : ev.relative_path,
        ...(ev.document_title ? { document_title: ev.document_title } : {}),
        ...(ev.can_open_source !== undefined ? { can_open_source: ev.can_open_source } : {}),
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
  onRemoveEvidence,
  minEvidenceCount = 0,
  removeDisabled = false,
  emptyText = "暂无关联来源文档（手动新建概念）",
  extraContent,
  titleExtra,
}: {
  evidence: EvidenceWithStatus[];
  evidenceByDocument?: EvidenceDocumentGroup[];
  allSourcesRemoved: boolean;
  onOpenDocument?: (documentId: string, lineNo?: number) => void;
  /** AC-R4-06：提供时在每条证据右侧渲染移除按钮（待确认转正与已确认编辑态共用）。 */
  onRemoveEvidence?: (ev: EvidenceWithStatus) => void;
  /** 最少保留条数（转正页为 1、编辑页为 0）；达到下限时禁用删除并给出原因提示。 */
  minEvidenceCount?: number;
  removeDisabled?: boolean;
  emptyText?: string;
  /** Renders below the evidence list inside the same frame (FTS5 wakeup panel). */
  extraContent?: ReactNode;
  titleExtra?: ReactNode;
}) {
  const { token } = theme.useToken();
  const mutedStyle = { color: token.colorTextTertiary };
  const groups =
    evidenceByDocument && evidenceByDocument.length > 0
      ? evidenceByDocument
      : buildFallbackEvidenceGroups(evidence);
  const reachedMinEvidence = minEvidenceCount > 0 && evidence.length <= minEvidenceCount;

  // 4A：文档数 ≤ 3 默认全部展开，> 3 默认展开前 2 篇，避免出处跨多文时页面过长。
  const defaultActiveKeys =
    groups.length <= 3
      ? groups.map((g) => g.document_id)
      : groups.slice(0, 2).map((g) => g.document_id);

  return (
    <section className="space-y-2.5" data-testid="concept-evidence-section">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5">
          <span className="font-medium" style={{ color: token.colorTextSecondary }}>
            来源证据
          </span>
          {groups.length > 0 ? (
            <span className="font-normal tabular-nums" style={mutedStyle}>
              （{groups.length} 篇，共 {evidence.length} 处）
            </span>
          ) : null}
        </span>
        {titleExtra}
      </div>
      <div>
        <div className="space-y-2.5">
          {allSourcesRemoved && evidence.length > 0 ? (
            <div data-testid="all-sources-removed-notice">
              <Alert type="warning" showIcon title="已无来源文档，保留为独立概念" />
            </div>
          ) : null}

          {groups.length === 0 ? (
            <p className="m-0" style={{ color: token.colorTextTertiary }}>
              {emptyText}
            </p>
          ) : (
            <div data-testid="evidence-document-groups">
              <Collapse
                key={groups.map((g) => g.document_id).join("|")}
                size="small"
                defaultActiveKey={defaultActiveKeys}
                items={groups.map((group) => {
                  const canOpen = group.can_open_source !== false;
                  const sourceMissing = !group.source_exists;
                  const groupHeading =
                    sourceMissing || canOpen
                      ? group.relative_path || group.document_title || group.document_id
                      : group.document_title || "协作者文档";
                  return {
                    key: group.document_id,
                    label: (
                      <div
                        className="flex min-w-0 flex-wrap items-center gap-2"
                        data-testid="evidence-document-group"
                        data-document-path={
                          sourceMissing || canOpen ? group.relative_path : undefined
                        }
                        data-can-open={canOpen ? "true" : "false"}
                      >
                        <span
                          className="min-w-0 truncate font-medium"
                          style={{ color: token.colorText }}
                        >
                          {groupHeading}
                        </span>
                        <span className="shrink-0 tabular-nums" style={mutedStyle}>
                          {group.items.length} 处
                        </span>
                        {sourceMissing ? (
                          <Tag data-testid="evidence-source-removed" style={{ marginInlineEnd: 0 }}>
                            原文件已移除
                          </Tag>
                        ) : !canOpen ? (
                          <Tag
                            data-testid="evidence-restricted-source"
                            style={{ marginInlineEnd: 0 }}
                          >
                            他人材料（仅摘录）
                          </Tag>
                        ) : group.source_status === "drifted" ? (
                          // ADR-080 零彩底：琥珀点 + 主文字替代黄底 Tag
                          <span
                            className="inline-flex shrink-0 items-center gap-1.5 micro"
                            style={{ color: token.colorText }}
                          >
                            <span
                              aria-hidden="true"
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ background: token.colorWarning }}
                            />
                            原文有改动
                          </span>
                        ) : null}
                      </div>
                    ),
                    children: (
                      <div className="space-y-1.5">
                        {group.items.map((ev, index) => {
                          const clickable =
                            canOpen &&
                            ev.can_open_source !== false &&
                            group.source_exists &&
                            Boolean(onOpenDocument);
                          const removeAction = onRemoveEvidence ? (
                            <Tooltip
                              title={
                                reachedMinEvidence
                                  ? `至少保留 ${minEvidenceCount} 条来源证据`
                                  : "移除此出处"
                              }
                              trigger={["hover", "focus"]}
                            >
                              <Button
                                type="text"
                                size="small"
                                icon={<Trash2 />}
                                disabled={removeDisabled || reachedMinEvidence}
                                onClick={() => onRemoveEvidence(ev)}
                                aria-label={`移除出处 ${formatLocatorLabel(ev.locator)}`}
                                data-testid="btn-remove-evidence"
                                data-locator={ev.locator}
                              />
                            </Tooltip>
                          ) : undefined;
                          return (
                            <EvidenceLineRow
                              key={`${ev.document_id}-${ev.locator}-${index}`}
                              locator={ev.locator}
                              excerpt={ev.excerpt}
                              onClick={
                                clickable
                                  ? () =>
                                      onOpenDocument?.(
                                        group.document_id,
                                        parseEvidenceLineNo(ev.locator),
                                      )
                                  : undefined
                              }
                              action={removeAction}
                              testId="concept-evidence-item"
                            />
                          );
                        })}
                      </div>
                    ),
                  };
                })}
              />
            </div>
          )}

          {extraContent}
        </div>
      </div>
    </section>
  );
}
