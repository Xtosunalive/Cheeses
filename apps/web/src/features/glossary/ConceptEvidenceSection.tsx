import { parseLocatorLine, resolveEffectiveLocator } from "@/lib/locator-label";
import type {
  EvidenceDocumentGroup,
  EvidenceFreshnessStatus,
  EvidenceWithStatus,
} from "@cheeses/shared";
import { Alert, Collapse, Tag, theme } from "antd";
import type { ReactNode } from "react";
import { EvidenceDriftDiffBox, type EvidenceFreshnessContext } from "./EvidenceDriftDiffBox";
import { FreshnessDot } from "./FreshnessDot";
import { EvidenceLineRow, RemoveEvidenceButton } from "./evidence-line";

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
        (parseLocatorLine(a.locator) ?? Number.MAX_SAFE_INTEGER) -
        (parseLocatorLine(b.locator) ?? Number.MAX_SAFE_INTEGER),
    );
  }
  return groups;
}

/** 分组内引用的来源状态：任一条来源已变更即 `source_changed`，否则任一条来源已删除即 `source_deleted`。 */
function groupSourceFreshness(group: EvidenceDocumentGroup): EvidenceFreshnessStatus | undefined {
  if (group.items.some((ev) => ev.freshness === "source_changed")) return "source_changed";
  if (group.items.some((ev) => ev.freshness === "source_deleted")) return "source_deleted";
  return undefined;
}

/**
 * 4A：文档数 ≤ 3 默认全部展开，> 3 默认展开前 2 篇，避免出处跨多文时页面过长；
 * 含来源已变更 / 已删除引用的分组无论排第几都默认展开（#319）——折叠面板不渲染内容，
 * 否则列表的「待更新」信号在详情无处落地。
 */
function buildDefaultActiveKeys(groups: readonly EvidenceDocumentGroup[]): string[] {
  const base = groups.length <= 3 ? groups : groups.slice(0, 2);
  const changed = groups.filter((group) => groupSourceFreshness(group));
  return [...new Set([...base, ...changed].map((group) => group.document_id))];
}

/** 分组头「来源已变更」灯（#319）：只看引用级状态、不依赖文档同步状态；来源已删除沿用既有「原文件已移除」标签。 */
function EvidenceGroupChangedMarker({ group }: { readonly group: EvidenceDocumentGroup }) {
  if (groupSourceFreshness(group) !== "source_changed") return null;
  return (
    <FreshnessDot freshness="source_changed" showLabel testId="evidence-group-freshness-dot" />
  );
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
  titleExtra,
  freshnessContext,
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
  titleExtra?: ReactNode;
  /** v3.11 ADR-133：已确认概念只读态传入，在来源证据条目原地展示变更对比与同步引用。 */
  freshnessContext?: EvidenceFreshnessContext;
}) {
  const { token } = theme.useToken();
  const mutedStyle = { color: token.colorTextTertiary };
  const groups =
    evidenceByDocument && evidenceByDocument.length > 0
      ? evidenceByDocument
      : buildFallbackEvidenceGroups(evidence);

  const defaultActiveKeys = buildDefaultActiveKeys(groups);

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
                        <EvidenceGroupChangedMarker group={group} />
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
                            <RemoveEvidenceButton
                              evidence={evidence}
                              ev={ev}
                              minimum={minEvidenceCount}
                              disabled={removeDisabled}
                              onRemove={onRemoveEvidence}
                            />
                          ) : undefined;
                          return (
                            <div key={`${ev.document_id}-${ev.locator}-${index}`}>
                              <EvidenceLineRow
                                locator={ev.locator}
                                resolvedLocator={ev.resolved_locator}
                                excerpt={ev.excerpt}
                                onClick={
                                  clickable
                                    ? () =>
                                        onOpenDocument?.(
                                          group.document_id,
                                          resolveEffectiveLocator({
                                            locator: ev.locator,
                                            resolved_locator: ev.resolved_locator,
                                          }).lineNo,
                                        )
                                    : undefined
                                }
                                action={removeAction}
                                testId="concept-evidence-item"
                              />
                              {freshnessContext && !onRemoveEvidence ? (
                                <EvidenceDriftDiffBox
                                  evidence={ev}
                                  context={freshnessContext}
                                  onOpenSource={
                                    clickable
                                      ? () =>
                                          onOpenDocument?.(
                                            group.document_id,
                                            resolveEffectiveLocator({
                                              locator: ev.locator,
                                              resolved_locator: ev.resolved_locator,
                                            }).lineNo,
                                          )
                                      : undefined
                                  }
                                />
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    ),
                  };
                })}
              />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
