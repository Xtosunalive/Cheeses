import { ObsidianFileActions } from "@/components/shell/SidePanel";
import { formatLocatorLabel } from "@/lib/obsidian";
import {
  AimOutlined,
  ArrowRightOutlined,
  CloseOutlined,
  DownOutlined,
  FileTextOutlined,
  UpOutlined,
} from "@ant-design/icons";
import type { GraphEdge, GraphNode } from "@cheeses/shared";
import { Button, Card, Tag, theme } from "antd";
import { useEffect, useState } from "react";

const DEFAULT_VISIBLE_PROPERTIES = 3;

export type GraphExpansionTarget =
  | { kind: "node"; node: GraphNode }
  | {
      kind: "edge";
      edge: GraphEdge;
      sourceName: string;
      targetName: string;
    };

export interface ActiveExpansionCardProps {
  target: GraphExpansionTarget | null;
  libraryName: string;
  isFocusedCenter?: boolean;
  onClose: () => void;
  onOpenConcept: (conceptId: string) => void;
  onOpenDocument?: (
    documentId: string,
    lineNo?: number,
    fromConcept?: { id: string; name: string },
  ) => void;
  onFocusNode: (conceptId: string) => void;
}

export function ActiveExpansionCard({
  target,
  libraryName,
  isFocusedCenter = false,
  onClose,
  onOpenConcept,
  onOpenDocument,
  onFocusNode,
}: ActiveExpansionCardProps) {
  const [propertiesExpanded, setPropertiesExpanded] = useState(false);
  const { token } = theme.useToken();

  const activeTargetKey =
    target?.kind === "node"
      ? `node:${target.node.id}`
      : target?.kind === "edge"
        ? `edge:${target.edge.id}`
        : "";

  useEffect(() => {
    if (activeTargetKey) {
      setPropertiesExpanded(false);
    }
  }, [activeTargetKey]);

  if (!target) return null;

  const propertyEntries =
    target.kind === "node" ? Object.entries(target.node.properties ?? {}) : [];
  const hasOverflowProperties = propertyEntries.length > DEFAULT_VISIBLE_PROPERTIES;
  const visiblePropertyEntries = propertiesExpanded
    ? propertyEntries
    : propertyEntries.slice(0, DEFAULT_VISIBLE_PROPERTIES);

  const tileStyle: React.CSSProperties = {
    background: token.colorFillQuaternary,
    border: `1px solid ${token.colorBorderSecondary}`,
    borderRadius: 6,
  };

  return (
    <aside
      className="flex max-h-[calc(100vh-112px)] w-[324px] max-w-[calc(100vw-32px)] flex-col shadow-md rounded-[10px]"
      data-testid="graph-expansion-card"
    >
      <Card
        size="small"
        title={
          <div className="min-w-0 py-0.5">
            <div style={{ color: token.colorTextTertiary }}>
              {target.kind === "node" ? "概念详情" : "显式关系"}
            </div>
            <div className="truncate font-semibold" style={{ color: token.colorText }}>
              {target.kind === "node" ? target.node.name : target.edge.relation_display_name}
            </div>
          </div>
        }
        extra={
          <Button
            type="text"
            size="small"
            icon={<CloseOutlined />}
            onClick={onClose}
            aria-label="关闭信息卡"
          />
        }
        styles={{
          body: {
            padding: 14,
            maxHeight: "calc(100vh - 180px)",
            overflowY: "auto",
          },
        }}
      >
        {target.kind === "node" ? (
          <div className="space-y-3">
            {target.node.aliases.length > 0 || target.node.tags.length > 0 ? (
              <div className="space-y-1.5">
                {target.node.aliases.length > 0 ? (
                  <div style={{ color: token.colorTextTertiary }}>
                    别名：{target.node.aliases.join("、")}
                  </div>
                ) : null}
                {target.node.tags.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {target.node.tags.map((tag) => (
                      <Tag key={tag} style={{ marginInlineEnd: 0 }}>
                        {tag}
                      </Tag>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="space-y-1">
              <div style={{ color: token.colorTextTertiary }}>简介</div>
              <p
                className="m-0"
                style={{ color: token.colorText }}
                data-testid="expansion-node-summary"
              >
                {target.node.summary}
              </p>
            </div>

            <div className="space-y-1.5">
              <div style={{ color: token.colorTextTertiary }}>核心要点</div>
              <ul className="m-0 list-none space-y-1.5 pl-0" data-testid="expansion-node-keypoints">
                {target.node.key_points.slice(0, 3).map((point, index) => (
                  <li
                    key={`${target.node.id}-kp-${index}`}
                    className="flex items-start gap-2"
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

            {propertyEntries.length > 0 ? (
              <div
                className="space-y-1.5 pt-2"
                style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
                data-testid="expansion-node-properties"
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="font-medium tabular-nums"
                    style={{ color: token.colorTextTertiary }}
                  >
                    属性（{propertyEntries.length}）
                  </span>
                  {hasOverflowProperties ? (
                    <Button
                      type="text"
                      size="small"
                      onClick={() => setPropertiesExpanded((prev) => !prev)}
                      aria-expanded={propertiesExpanded}
                      aria-controls="expansion-node-properties-list"
                      data-testid="btn-toggle-expansion-properties"
                    >
                      {propertiesExpanded ? (
                        <span className="inline-flex items-center gap-1">
                          <span>收起</span>
                          <UpOutlined aria-hidden="true" />
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1">
                          <span>
                            展开其余 {propertyEntries.length - DEFAULT_VISIBLE_PROPERTIES} 项
                          </span>
                          <DownOutlined aria-hidden="true" />
                        </span>
                      )}
                    </Button>
                  ) : null}
                </div>
                <dl
                  id="expansion-node-properties-list"
                  className="m-0"
                  style={{ ...tileStyle, overflow: "hidden" }}
                >
                  {visiblePropertyEntries.map(([key, value], index) => (
                    <div
                      key={key}
                      className="flex items-baseline justify-between gap-3 px-2.5 py-1.5"
                      style={
                        index > 0
                          ? { borderTop: `1px solid ${token.colorBorderSecondary}` }
                          : undefined
                      }
                      data-testid="expansion-property-row"
                    >
                      <dt className="shrink-0" style={{ color: token.colorTextTertiary }}>
                        {key}
                      </dt>
                      <dd
                        className="m-0 min-w-0 break-words text-right"
                        style={{ color: token.colorText }}
                      >
                        {String(value)}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ) : null}

            {target.node.first_evidence ? (
              <div
                className="pt-2"
                style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
                data-testid="expansion-node-evidence"
              >
                {target.node.first_evidence.source_exists && onOpenDocument ? (
                  <button
                    type="button"
                    onClick={() => {
                      const lineMatch = /^L?(\d+)$/i.exec(
                        target.node.first_evidence!.locator.trim(),
                      );
                      const lineNo = lineMatch?.[1] ? Number.parseInt(lineMatch[1], 10) : undefined;
                      onOpenDocument(target.node.first_evidence!.document_id, lineNo, {
                        id: target.node.id,
                        name: target.node.name,
                      });
                    }}
                    className="flex w-full cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left hover:underline"
                    style={{ color: token.colorTextSecondary }}
                    data-testid="expansion-open-source-doc"
                  >
                    <FileTextOutlined
                      className="shrink-0"
                      style={{ color: token.colorTextTertiary }}
                    />
                    <span className="truncate">
                      出处：{target.node.first_evidence.relative_path}{" "}
                      {formatLocatorLabel(target.node.first_evidence.locator)}
                      {target.node.evidence_count > 1
                        ? `（共 ${target.node.evidence_count} 处）`
                        : ""}
                    </span>
                  </button>
                ) : (
                  <div
                    className="flex items-center gap-1.5"
                    style={{ color: token.colorTextTertiary }}
                  >
                    <FileTextOutlined className="shrink-0" />
                    <span className="truncate">
                      出处：{target.node.first_evidence.relative_path}
                      {!target.node.first_evidence.source_exists ? "（原文件已移除）" : ""}
                    </span>
                  </div>
                )}
              </div>
            ) : null}

            <div
              className="flex items-center gap-2 pt-2"
              style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
            >
              <Button
                type="primary"
                size="small"
                className="flex-1"
                onClick={() => onOpenConcept(target.node.id)}
                data-testid="graph-open-concept"
              >
                打开概念页
              </Button>
              {!isFocusedCenter ? (
                <Button
                  size="small"
                  icon={<AimOutlined />}
                  onClick={() => onFocusNode(target.node.id)}
                  data-testid="graph-focus-node"
                >
                  聚焦 1 跳
                </Button>
              ) : null}
              {target.node.note_path ? (
                <ObsidianFileActions
                  libraryName={libraryName}
                  relativePath={target.node.note_path}
                  showCopyPath={false}
                />
              ) : null}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5 px-2.5 py-2" style={tileStyle}>
              <span className="font-medium" style={{ color: token.colorText }}>
                {target.sourceName}
              </span>
              <ArrowRightOutlined
                className="shrink-0"
                style={{ color: token.colorTextTertiary }}
                aria-hidden="true"
              />
              <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                {target.edge.relation_display_name}
              </Tag>
              <ArrowRightOutlined
                className="shrink-0"
                style={{ color: token.colorTextTertiary }}
                aria-hidden="true"
              />
              <span className="font-medium" style={{ color: token.colorText }}>
                {target.targetName}
              </span>
            </div>

            <div className="space-y-1">
              <div style={{ color: token.colorTextTertiary }}>成立依据</div>
              <p
                className="m-0"
                style={{ color: token.colorText }}
                data-testid="expansion-edge-rationale"
              >
                {target.edge.rationale}
              </p>
            </div>

            <div
              className="flex items-center gap-2 pt-2"
              style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
            >
              <Button
                size="small"
                className="flex-1"
                onClick={() => onFocusNode(target.edge.source_id)}
                data-testid="graph-focus-source"
              >
                查看起点
              </Button>
              <Button
                size="small"
                className="flex-1"
                onClick={() => onFocusNode(target.edge.target_id)}
                data-testid="graph-focus-target"
              >
                查看终点
              </Button>
            </div>
          </div>
        )}
      </Card>
    </aside>
  );
}
