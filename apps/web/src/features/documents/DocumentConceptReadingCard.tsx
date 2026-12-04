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
import { Button, Popconfirm, Spin, Tag, theme } from "antd";
import type { CSSProperties } from "react";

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
  /** Optional DOM id for the card root, letting an external toggle wire aria-controls. */
  containerId?: string;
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
  containerId,
}: DocumentConceptReadingCardProps) {
  const { token } = theme.useToken();
  const detailQuery = useQuery({
    queryKey: conceptId ? queryKeys.conceptDetail(conceptId) : ["concept-detail-disabled"],
    queryFn: () => apiClient.getConceptDetail(conceptId!),
    enabled: kind === "certified" && Boolean(conceptId),
  });

  const hasMultipleLines = lines.length > 1;
  const currentLineNo = lines[activeLineIndex] ?? lines[0] ?? null;

  const mutedStyle = { color: token.colorTextTertiary } as CSSProperties;

  return (
    <div
      id={containerId}
      className="mt-2 space-y-2.5 pt-2"
      style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
      data-testid="doc-concept-reading-card"
    >
      {/* Occurrence navigator */}
      {lines.length > 0 ? (
        <div
          className="flex items-center justify-between gap-2 rounded-[6px] px-2 py-1.5"
          style={{ background: token.colorFillQuaternary }}
        >
          <span className="truncate tabular-nums" style={{ color: token.colorTextSecondary }}>
            {hasMultipleLines
              ? `全文出现 ${lines.length} 处（当前 L${currentLineNo}）`
              : `位置 L${currentLineNo}`}
          </span>
          {hasMultipleLines ? (
            <div className="flex shrink-0 items-center gap-0.5">
              <Button
                type="text"
                size="small"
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
                type="text"
                size="small"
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
          <p className="m-0 leading-relaxed" style={{ color: token.colorTextSecondary }}>
            该概念尚未确认落盘。左侧正文已高亮其出现位置，可点击「去确认」在右侧滑出抽屉对照原文补齐简介与核心要点。
          </p>
          <div className="flex items-center gap-1.5">
            <Button
              type="primary"
              size="small"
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
              <Popconfirm
                title="确认永久忽略该待确认概念？"
                description="忽略后写入永久驳回记录，该候选以后不会再出现。"
                okText="永久忽略"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={onRejectPending}
              >
                <Button
                  size="small"
                  loading={isRejecting}
                  onClick={(e) => {
                    e.stopPropagation();
                  }}
                >
                  忽略
                </Button>
              </Popconfirm>
            ) : null}
          </div>
        </div>
      ) : detailQuery.isLoading ? (
        <div className="flex justify-center py-3">
          <Spin size="small" />
        </div>
      ) : detailQuery.isError || !detailQuery.data ? (
        <div style={mutedStyle}>无法加载概念详情</div>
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
                  <div className="font-medium" style={mutedStyle}>
                    简介
                  </div>
                  <p
                    className="m-0 leading-relaxed"
                    style={{ color: token.colorText }}
                    data-testid="reading-card-summary"
                  >
                    {concept.summary}
                  </p>
                </div>
              ) : null}

              {/* Key points */}
              {concept.key_points.length > 0 ? (
                <div className="space-y-1">
                  <div className="font-medium" style={mutedStyle}>
                    核心要点
                  </div>
                  <ul className="m-0 list-none space-y-1 pl-0" data-testid="reading-card-keypoints">
                    {concept.key_points.slice(0, 3).map((point, idx) => (
                      <li
                        key={`${concept.id}-kp-${idx}`}
                        className="flex items-start gap-1.5"
                        style={{ color: token.colorTextSecondary }}
                      >
                        <span
                          className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{ background: token.colorPrimary }}
                        />
                        <span>{point}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {/* Compact properties */}
              {propertyEntries.length > 0 ? (
                <dl
                  className="m-0 overflow-hidden rounded-[6px]"
                  style={{
                    background: token.colorFillQuaternary,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  {propertyEntries.map(([key, value], idx) => (
                    <div
                      key={key}
                      className="flex items-baseline justify-between gap-2 px-2 py-1"
                      style={
                        idx > 0
                          ? { borderTop: `1px solid ${token.colorBorderSecondary}` }
                          : undefined
                      }
                    >
                      <dt className="shrink-0" style={mutedStyle}>
                        {key}
                      </dt>
                      <dd className="m-0 truncate text-right" style={{ color: token.colorText }}>
                        {String(value)}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : null}

              {/* In-document explicit relations */}
              {inDocRelations.length > 0 ? (
                <div className="space-y-1" data-testid="reading-card-indoc-relations">
                  <div className="font-medium" style={mutedStyle}>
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
                          className="flex w-full cursor-pointer items-center gap-1.5 rounded-[6px] px-2 py-1.5 text-left transition-colors"
                          style={{
                            background: token.colorFillQuaternary,
                            border: `1px solid ${token.colorBorderSecondary}`,
                            color: token.colorText,
                          }}
                          data-testid="reading-card-indoc-relation-item"
                        >
                          {/* W-15: the arrow stays decorative; its wrapper exposes the
                              direction semantics that the visual glyph alone carried. */}
                          {rel.direction === "outgoing" ? (
                            <span
                              className="inline-flex shrink-0"
                              role="img"
                              aria-label="当前概念指向对方"
                            >
                              <ArrowRightOutlined
                                className="shrink-0"
                                style={mutedStyle}
                                aria-hidden="true"
                              />
                            </span>
                          ) : (
                            <span
                              className="inline-flex shrink-0"
                              role="img"
                              aria-label="对方指向当前概念"
                            >
                              <ArrowLeftOutlined
                                className="shrink-0"
                                style={mutedStyle}
                                aria-hidden="true"
                              />
                            </span>
                          )}
                          <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                            {rel.relation_display_name}
                          </Tag>
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: peerPalette.dot }}
                          />
                          <span className="truncate font-medium">{rel.peer_name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {/* Cross-document relations banner + Graph jump */}
              {crossDocRelationsCount > 0 ? (
                <div
                  className="flex items-center justify-between gap-2 rounded-[6px] px-2.5 py-1.5"
                  style={{
                    background: token.colorFillQuaternary,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                  data-testid="reading-card-crossdoc-relations"
                >
                  <span className="tabular-nums" style={{ color: token.colorTextSecondary }}>
                    另有 {crossDocRelationsCount} 条跨文档关系
                  </span>
                  <Button
                    type="text"
                    size="small"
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
                  type="primary"
                  size="small"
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
                  size="small"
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
                  type="text"
                  size="small"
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
