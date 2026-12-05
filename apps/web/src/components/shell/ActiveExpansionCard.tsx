import { ObsidianFileActions } from "@/components/shell/SidePanel";
import { formatLocatorLabel } from "@/lib/obsidian";
import type { GraphEdge, GraphNode } from "@cheeses/shared";
import { Button, Tag, Tooltip, theme } from "antd";
import { ArrowRight, Crosshair, FileText, X } from "lucide-react";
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

/**
 * 图谱浮卡（ADR-082 轻量化重构）：零「概念详情 / 简介」废标题——首行即名称 + 标签 + 关闭；
 * 正文紧随其后；出处收成单行轻量元信息（左侧路径、右侧等宽 `L 行号 · N处`）；
 * 底部主次分明：唯一主按钮「打开概念页」+「聚焦 1 跳 / Obsidian」降级 32×32 图标钮
 * （`ADR-063` 保留文字清单经本裁决同步移除）；材质 = 玻璃底 + 弥散投影 + 极细描边
 * （theme.css 图谱表面常量）。
 */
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

  return (
    <aside
      className="flex max-h-[calc(100vh-112px)] w-[324px] max-w-[calc(100vw-32px)] flex-col rounded-[10px] p-4"
      style={{
        background: "var(--graph-glass-bg)",
        backdropFilter: "blur(8px)",
        border: "1px solid var(--graph-card-border)",
        boxShadow: "var(--graph-card-shadow)",
      }}
      data-testid="graph-expansion-card"
    >
      <div
        className="min-h-0 space-y-3.5 overflow-y-auto overflow-x-hidden"
        style={{ maxHeight: "calc(100vh - 180px)" }}
      >
        {target.kind === "node" ? (
          <>
            {/* 首行：名称 + 标签紧随 + 关闭（零废标题、零分割线） */}
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h3
                  className="m-0 truncate graph-card-title leading-snug"
                  style={{ color: token.colorText }}
                >
                  {target.node.name}
                </h3>
                {target.node.tags.map((tag) => (
                  <span
                    key={tag}
                    className="shrink-0 rounded px-1.5 py-0.5 micro"
                    style={{
                      background: token.colorFillQuaternary,
                      color: token.colorTextTertiary,
                    }}
                  >
                    {tag}
                  </span>
                ))}
              </div>
              <Button
                type="text"
                size="small"
                icon={<X aria-hidden="true" />}
                onClick={onClose}
                aria-label="关闭信息卡"
                style={{ marginTop: -4, marginRight: -4 }}
                className="shrink-0"
              />
            </div>

            {target.node.aliases.length > 0 ? (
              <div className="micro" style={{ color: token.colorTextTertiary }}>
                别名：{target.node.aliases.join("、")}
              </div>
            ) : null}

            {/* 标题下方正文天然是简介，不再冠「简介」标签 */}
            <p
              className="graph-card-summary m-0"
              style={{ color: token.colorTextSecondary }}
              data-testid="expansion-node-summary"
            >
              {target.node.summary}
            </p>

            {target.node.key_points.length > 0 ? (
              <div className="space-y-1.5" style={{ marginTop: 16 }}>
                <div
                  className="graph-card-label"
                  style={{ color: "var(--graph-card-muted)", marginBottom: 6 }}
                >
                  核心要点
                </div>
                <ul
                  className="m-0 list-none space-y-1.5 pl-0"
                  data-testid="expansion-node-keypoints"
                >
                  {target.node.key_points.slice(0, 3).map((point, index) => (
                    <li
                      key={`${target.node.id}-kp-${index}`}
                      className="flex items-start gap-2"
                      style={{ color: token.colorText }}
                    >
                      {/* ADR-083：4px 浅灰点 margin-top 9px 严格对齐首行文字垂直中线 */}
                      <span
                        aria-hidden="true"
                        className="mt-[9px] h-1 w-1 shrink-0 rounded-full"
                        style={{ background: "var(--graph-card-muted)" }}
                      />
                      <span className="graph-card-bullet-text min-w-0 break-words">{point}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {propertyEntries.length > 0 ? (
              <div className="space-y-1.5" data-testid="expansion-node-properties">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="graph-card-label tabular-nums"
                    style={{ color: "var(--graph-card-muted)" }}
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
                      {propertiesExpanded
                        ? "收起"
                        : `展开其余 ${propertyEntries.length - DEFAULT_VISIBLE_PROPERTIES} 项`}
                    </Button>
                  ) : null}
                </div>
                <dl id="expansion-node-properties-list" className="m-0">
                  {visiblePropertyEntries.map(([key, value], index) => (
                    <div
                      key={key}
                      className="flex items-baseline justify-between gap-3 py-1.5"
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

            {/* 出处单行元信息：左路径可点、右等宽行号 · 处数（零三明治横线） */}
            {target.node.first_evidence ? (
              <div
                className="graph-card-meta flex items-center justify-between gap-2"
                style={{ color: "var(--graph-card-muted)" }}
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
                    className="flex min-w-0 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left hover:underline"
                    style={{ color: token.colorTextTertiary }}
                    data-testid="expansion-open-source-doc"
                  >
                    <FileText aria-hidden="true" className="shrink-0 opacity-70" />
                    <span className="truncate font-mono">
                      {target.node.first_evidence.relative_path}
                    </span>
                  </button>
                ) : (
                  <span
                    className="flex min-w-0 items-center gap-1.5"
                    style={{ color: token.colorTextTertiary }}
                  >
                    <FileText aria-hidden="true" className="shrink-0 opacity-70" />
                    <span className="truncate font-mono">
                      {target.node.first_evidence.relative_path}
                      {!target.node.first_evidence.source_exists ? "（原文件已移除）" : ""}
                    </span>
                  </span>
                )}
                <span className="flex shrink-0 items-center gap-1 font-mono tabular-nums">
                  <span aria-hidden="true">
                    {formatLocatorLabel(target.node.first_evidence.locator)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{target.node.evidence_count}处</span>
                </span>
              </div>
            ) : null}

            {/* 底部主次分明：唯一主按钮 + 右侧 32×32 图标钮（ADR-063 清单经 ADR-082 同步移除） */}
            <div className="flex items-center gap-2">
              <Button
                type="primary"
                className="flex-1"
                onClick={() => onOpenConcept(target.node.id)}
                data-testid="graph-open-concept"
              >
                打开概念页
              </Button>
              {!isFocusedCenter ? (
                <Tooltip title="聚焦 1 跳关联节点" trigger={["hover", "focus"]}>
                  <Button
                    type="text"
                    aria-label="聚焦 1 跳"
                    icon={<Crosshair aria-hidden="true" />}
                    onClick={() => onFocusNode(target.node.id)}
                    style={{
                      width: token.controlHeight,
                      height: token.controlHeight,
                      padding: 0,
                      background: token.colorFillQuaternary,
                    }}
                    data-testid="graph-focus-node"
                  />
                </Tooltip>
              ) : null}
              {target.node.note_path ? (
                <ObsidianFileActions
                  libraryName={libraryName}
                  relativePath={target.node.note_path}
                  showCopyPath={false}
                  iconOnly={true}
                  tooltipPlacement="left"
                />
              ) : null}
            </div>
          </>
        ) : (
          <div className="space-y-3">
            {/* 关系行：起点 → 类型 → 终点（零「显式关系」废标题、零瓦片底） */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium" style={{ color: token.colorText }}>
                {target.sourceName}
              </span>
              <ArrowRight
                className="shrink-0"
                style={{ color: token.colorTextTertiary }}
                aria-hidden="true"
              />
              <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                {target.edge.relation_display_name}
              </Tag>
              <ArrowRight
                className="shrink-0"
                style={{ color: token.colorTextTertiary }}
                aria-hidden="true"
              />
              <span className="font-medium" style={{ color: token.colorText }}>
                {target.targetName}
              </span>
            </div>

            <div className="space-y-1">
              <div className="graph-card-label" style={{ color: "var(--graph-card-muted)" }}>
                成立依据
              </div>
              <p
                className="m-0"
                style={{ color: token.colorTextSecondary }}
                data-testid="expansion-edge-rationale"
              >
                {target.edge.rationale}
              </p>
            </div>

            <div className="flex items-center gap-2">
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
      </div>
    </aside>
  );
}
