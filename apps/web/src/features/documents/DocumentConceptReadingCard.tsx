import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { apiClient } from "@/lib/api-client";
import { getConceptPaletteVars } from "@/lib/concept-palette";
import { queryKeys } from "@/lib/query-keys";
import {
  ApartmentOutlined,
  ArrowLeftOutlined,
  ArrowRightOutlined,
  DownOutlined,
  EditOutlined,
  ExpandOutlined,
  UpOutlined,
} from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Spin } from "antd";

export interface DocumentConceptReadingCardProps {
  kind: "certified" | "pending";
  conceptId?: string;
  pendingKey?: string;
  lines: number[];
  activeLineIndex: number;
  docCertifiedEntityById: Map<string, { entityKey: string; colorIndex: number; name: string }>;
  onJumpLineIndex: (nextIndex: number) => void;
  onSelectPeerConcept: (entityKey: string) => void;
  onOpenEditDrawer: () => void;
  onOpenFullConcept: () => void;
  onOpenInGraph: (conceptId: string) => void;
  onRejectPending?: () => void;
  isRejecting?: boolean;
}

export function DocumentConceptReadingCard({
  kind,
  conceptId,
  lines,
  activeLineIndex,
  docCertifiedEntityById,
  onJumpLineIndex,
  onSelectPeerConcept,
  onOpenEditDrawer,
  onOpenFullConcept,
  onOpenInGraph,
  onRejectPending,
  isRejecting = false,
}: DocumentConceptReadingCardProps) {
  const detailQuery = useQuery({
    queryKey: conceptId ? queryKeys.conceptDetail(conceptId) : ["concept-detail-disabled"],
    queryFn: () => apiClient.getConceptDetail(conceptId!),
    enabled: kind === "certified" && Boolean(conceptId),
  });

  const hasMultipleLines = lines.length > 1;
  const currentLineNo = lines[activeLineIndex] ?? lines[0] ?? null;

  return (
    <div className="mt-2 pt-2 border-t-hairline space-y-2.5" data-testid="doc-concept-reading-card">
      {/* Occurrence navigator */}
      {lines.length > 0 ? (
        <div className="flex items-center justify-between gap-2 rounded-[6px] bg-[var(--surface-panel)] px-2 py-1.5 t-12">
          <span className="text-[var(--text-secondary)] tabular-nums truncate">
            {hasMultipleLines
              ? `全文出现 ${lines.length} 处（当前第 ${currentLineNo} 行）`
              : `出现在第 ${currentLineNo} 行`}
          </span>
          {hasMultipleLines ? (
            <div className="flex items-center gap-0.5 shrink-0">
              <Button
                variant="ghost"
                size="icon"
                icon={<UpOutlined />}
                aria-label="上一处出现位置"
                onClick={(e) => {
                  e.stopPropagation();
                  const prev = (activeLineIndex - 1 + lines.length) % lines.length;
                  onJumpLineIndex(prev);
                }}
                data-testid="btn-prev-occurrence"
              />
              <Button
                variant="ghost"
                size="icon"
                icon={<DownOutlined />}
                aria-label="下一处出现位置"
                onClick={(e) => {
                  e.stopPropagation();
                  const next = (activeLineIndex + 1) % lines.length;
                  onJumpLineIndex(next);
                }}
                data-testid="btn-next-occurrence"
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {kind === "pending" ? (
        <div className="space-y-2">
          <p className="t-12 text-[var(--text-secondary)] m-0 leading-relaxed">
            该概念尚未确认落盘。左侧正文已高亮其出现位置，可点击「去确认」在右侧滑出抽屉对照原文补齐简介与核心要点。
          </p>
          <div className="flex items-center gap-1.5">
            <Button
              variant="primary"
              size="sm"
              className="flex-1"
              onClick={(e) => {
                e.stopPropagation();
                onOpenEditDrawer();
              }}
              data-testid="btn-reading-confirm-pending"
            >
              去确认并润色
            </Button>
            {onRejectPending ? (
              <Button
                variant="secondary"
                size="sm"
                loading={isRejecting}
                onClick={(e) => {
                  e.stopPropagation();
                  onRejectPending();
                }}
              >
                忽略
              </Button>
            ) : null}
          </div>
        </div>
      ) : detailQuery.isLoading ? (
        <div className="py-3 flex justify-center">
          <Spin size="small" />
        </div>
      ) : detailQuery.isError || !detailQuery.data ? (
        <div className="t-12 text-[var(--text-muted)]">无法加载概念详情</div>
      ) : (
        (() => {
          const { concept, relations } = detailQuery.data;
          const propertyEntries = Object.entries(concept.properties ?? {}).slice(0, 3);
          const inDocRelations = relations.filter((rel) => docCertifiedEntityById.has(rel.peer_id));
          const crossDocRelationsCount = relations.length - inDocRelations.length;

          return (
            <div className="space-y-2.5">
              {/* Summary */}
              {concept.summary ? (
                <div className="space-y-0.5">
                  <div className="t-12 font-medium text-[var(--text-muted)]">简介</div>
                  <p
                    className="t-12 text-[var(--text-primary)] m-0 leading-relaxed"
                    data-testid="reading-card-summary"
                  >
                    {concept.summary}
                  </p>
                </div>
              ) : null}

              {/* Key points */}
              {concept.key_points.length > 0 ? (
                <div className="space-y-1">
                  <div className="t-12 font-medium text-[var(--text-muted)]">核心要点</div>
                  <ul className="space-y-1 m-0 pl-0 list-none" data-testid="reading-card-keypoints">
                    {concept.key_points.slice(0, 3).map((point, idx) => (
                      <li
                        key={`${concept.id}-kp-${idx}`}
                        className="flex items-start gap-1.5 t-12 text-[var(--text-secondary)]"
                      >
                        <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-solid)]" />
                        <span>{point}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {/* Compact properties */}
              {propertyEntries.length > 0 ? (
                <dl className="m-0 rounded-[6px] border-hairline bg-[var(--surface-panel)] divide-y divide-[var(--border-hairline)]">
                  {propertyEntries.map(([key, value]) => (
                    <div
                      key={key}
                      className="flex items-baseline justify-between gap-2 px-2 py-1 t-12"
                    >
                      <dt className="text-[var(--text-muted)] shrink-0">{key}</dt>
                      <dd className="m-0 text-[var(--text-primary)] text-right truncate">
                        {String(value)}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : null}

              {/* In-document explicit relations */}
              {inDocRelations.length > 0 ? (
                <div className="space-y-1" data-testid="reading-card-indoc-relations">
                  <div className="t-12 font-medium text-[var(--text-muted)]">
                    与本文其他概念的关系（{inDocRelations.length}）
                  </div>
                  <div className="space-y-1">
                    {inDocRelations.map((rel) => {
                      const peerInfo = docCertifiedEntityById.get(rel.peer_id);
                      const peerPalette = getConceptPaletteVars(peerInfo?.colorIndex ?? 0);
                      return (
                        <button
                          key={rel.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (peerInfo) {
                              onSelectPeerConcept(peerInfo.entityKey);
                            }
                          }}
                          className="flex w-full items-center gap-1.5 rounded-[6px] border-hairline bg-[var(--surface-panel)] hover:bg-[var(--surface-subtle)] px-2 py-1.5 text-left t-12 transition-colors cursor-pointer"
                          data-testid="reading-card-indoc-relation-item"
                        >
                          {rel.direction === "outgoing" ? (
                            <ArrowRightOutlined
                              className="text-[10px] text-[var(--text-muted)] shrink-0"
                              aria-hidden="true"
                            />
                          ) : (
                            <ArrowLeftOutlined
                              className="text-[10px] text-[var(--text-muted)] shrink-0"
                              aria-hidden="true"
                            />
                          )}
                          <Badge tone="indigo">{rel.relation_display_name}</Badge>
                          <span
                            className="h-2 w-2 rounded-full shrink-0"
                            style={{ backgroundColor: peerPalette.dot }}
                          />
                          <span className="font-medium text-[var(--text-primary)] truncate">
                            {rel.peer_name}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {/* Cross-document relations banner + Graph jump */}
              {crossDocRelationsCount > 0 ? (
                <div
                  className="flex items-center justify-between gap-2 rounded-[6px] border-hairline bg-[var(--surface-panel)] px-2.5 py-1.5 t-12"
                  data-testid="reading-card-crossdoc-relations"
                >
                  <span className="text-[var(--text-secondary)] tabular-nums">
                    另有 {crossDocRelationsCount} 条跨文档关系
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<ApartmentOutlined />}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenInGraph(concept.id);
                    }}
                    data-testid="btn-reading-card-crossdoc-graph"
                  >
                    图谱查看
                  </Button>
                </div>
              ) : null}

              {/* Action bar */}
              <div className="flex items-center gap-1.5 pt-1">
                <Button
                  variant="primary"
                  size="sm"
                  icon={<EditOutlined />}
                  className="flex-1"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenEditDrawer();
                  }}
                  data-testid="btn-reading-card-edit"
                >
                  编辑
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<ApartmentOutlined />}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenInGraph(concept.id);
                  }}
                  data-testid="btn-reading-card-graph"
                >
                  图谱
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<ExpandOutlined />}
                  aria-label="打开完整概念页"
                  title="打开完整概念页"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenFullConcept();
                  }}
                  data-testid="btn-reading-card-full-concept"
                />
              </div>
            </div>
          );
        })()
      )}
    </div>
  );
}
