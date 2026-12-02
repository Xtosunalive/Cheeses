import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { buildObsidianOpenUrl, formatLocatorLabel } from "@/lib/obsidian";
import {
  AimOutlined,
  ArrowRightOutlined,
  CloseOutlined,
  DownOutlined,
  ExportOutlined,
  FileTextOutlined,
  UpOutlined,
} from "@ant-design/icons";
import type { GraphEdge, GraphNode } from "@cheeses/shared";
import { Button as AntButton, Card } from "antd";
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
  onOpenDocument?: (documentId: string) => void;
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
      className="w-[324px] max-w-[calc(100vw-32px)] max-h-[calc(100vh-112px)] flex flex-col shadow-md rounded-[10px]"
      data-testid="graph-expansion-card"
    >
      <Card
        size="small"
        title={
          <div className="min-w-0 py-0.5">
            <div className="t-12 font-normal text-[var(--text-muted)]">
              {target.kind === "node" ? "概念详情" : "显式关系"}
            </div>
            <div className="t-15 font-semibold text-[var(--text-primary)] truncate">
              {target.kind === "node" ? target.node.name : target.edge.relation_display_name}
            </div>
          </div>
        }
        extra={
          <Button
            variant="ghost"
            size="icon"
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
                  <div className="t-12 text-[var(--text-muted)]">
                    别名：{target.node.aliases.join("、")}
                  </div>
                ) : null}
                {target.node.tags.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {target.node.tags.map((tag) => (
                      <Badge key={tag} tone="slate">
                        {tag}
                      </Badge>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="space-y-1">
              <div className="t-12 font-medium text-[var(--text-muted)]">简介</div>
              <p
                className="t-13 text-[var(--text-primary)] m-0"
                data-testid="expansion-node-summary"
              >
                {target.node.summary}
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="t-12 font-medium text-[var(--text-muted)]">核心要点</div>
              <ul className="space-y-1.5 m-0 pl-0 list-none" data-testid="expansion-node-keypoints">
                {target.node.key_points.slice(0, 3).map((point, index) => (
                  <li
                    key={`${target.node.id}-kp-${index}`}
                    className="flex items-start gap-2 t-13 text-[var(--text-secondary)]"
                  >
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-solid)]" />
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            </div>

            {propertyEntries.length > 0 ? (
              <div
                className="space-y-1.5 pt-2 border-t-hairline"
                data-testid="expansion-node-properties"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="t-12 font-medium text-[var(--text-muted)] tabular-nums">
                    属性（{propertyEntries.length}）
                  </span>
                  {hasOverflowProperties ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setPropertiesExpanded((prev) => !prev)}
                      data-testid="btn-toggle-expansion-properties"
                    >
                      {propertiesExpanded ? (
                        <span className="inline-flex items-center gap-1">
                          <span>收起</span>
                          <UpOutlined className="text-[10px]" aria-hidden="true" />
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1">
                          <span>
                            展开其余 {propertyEntries.length - DEFAULT_VISIBLE_PROPERTIES} 项
                          </span>
                          <DownOutlined className="text-[10px]" aria-hidden="true" />
                        </span>
                      )}
                    </Button>
                  ) : null}
                </div>
                <dl className="m-0 rounded-[6px] border-hairline bg-[var(--surface-panel)] divide-y divide-[var(--border-hairline)]">
                  {visiblePropertyEntries.map(([key, value]) => (
                    <div
                      key={key}
                      className="flex items-baseline justify-between gap-3 px-2.5 py-1.5 t-12"
                      data-testid="expansion-property-row"
                    >
                      <dt className="text-[var(--text-muted)] shrink-0">{key}</dt>
                      <dd className="m-0 text-[var(--text-primary)] text-right break-words min-w-0">
                        {String(value)}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ) : null}

            {target.node.first_evidence ? (
              <div className="pt-2 border-t-hairline" data-testid="expansion-node-evidence">
                {target.node.first_evidence.source_exists && onOpenDocument ? (
                  <button
                    type="button"
                    onClick={() => onOpenDocument(target.node.first_evidence!.document_id)}
                    className="flex w-full items-center gap-1.5 text-left t-12 text-[var(--text-secondary)] hover:text-[var(--accent-text)] cursor-pointer bg-transparent border-0 p-0"
                    data-testid="expansion-open-source-doc"
                  >
                    <FileTextOutlined className="shrink-0 text-[var(--text-muted)]" />
                    <span className="truncate">
                      出处：{target.node.first_evidence.relative_path}{" "}
                      {formatLocatorLabel(target.node.first_evidence.locator)}
                      {target.node.evidence_count > 1
                        ? `（共 ${target.node.evidence_count} 处）`
                        : ""}
                    </span>
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5 t-12 text-[var(--text-muted)]">
                    <FileTextOutlined className="shrink-0" />
                    <span className="truncate">
                      出处：{target.node.first_evidence.relative_path}
                      {!target.node.first_evidence.source_exists ? "（原文件已移除）" : ""}
                    </span>
                  </div>
                )}
              </div>
            ) : null}

            <div className="flex items-center gap-2 pt-2 border-t-hairline">
              <Button
                variant="primary"
                size="sm"
                className="flex-1"
                onClick={() => onOpenConcept(target.node.id)}
                data-testid="graph-open-concept"
              >
                打开概念页
              </Button>
              {!isFocusedCenter ? (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<AimOutlined />}
                  onClick={() => onFocusNode(target.node.id)}
                  data-testid="graph-focus-node"
                >
                  聚焦 1 跳
                </Button>
              ) : null}
              {target.node.note_path ? (
                <AntButton
                  size="small"
                  href={buildObsidianOpenUrl(libraryName, target.node.note_path)}
                  icon={
                    <span aria-hidden="true">
                      <ExportOutlined />
                    </span>
                  }
                  title="在 Obsidian 打开"
                >
                  Obsidian
                </AntButton>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-1.5 flex-wrap rounded-[6px] border-hairline bg-[var(--surface-panel)] px-2.5 py-2 t-13">
              <span className="font-medium text-[var(--text-primary)]">{target.sourceName}</span>
              <ArrowRightOutlined className="text-[11px] text-[var(--text-muted)] shrink-0" />
              <Badge tone="indigo">{target.edge.relation_display_name}</Badge>
              <ArrowRightOutlined className="text-[11px] text-[var(--text-muted)] shrink-0" />
              <span className="font-medium text-[var(--text-primary)]">{target.targetName}</span>
            </div>

            <div className="space-y-1">
              <div className="t-12 font-medium text-[var(--text-muted)]">成立依据</div>
              <p
                className="t-13 text-[var(--text-primary)] m-0"
                data-testid="expansion-edge-rationale"
              >
                {target.edge.rationale}
              </p>
            </div>

            <div className="flex items-center gap-2 pt-2 border-t-hairline">
              <Button
                variant="secondary"
                size="sm"
                className="flex-1"
                onClick={() => onFocusNode(target.edge.source_id)}
                data-testid="graph-focus-source"
              >
                查看起点
              </Button>
              <Button
                variant="secondary"
                size="sm"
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
