import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { buildObsidianOpenUrl } from "@/lib/obsidian";
import type { GraphEdge, GraphNode } from "@cheeses/shared";
import { ArrowRight, ExternalLink, X } from "lucide-react";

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
  onClose: () => void;
  onOpenConcept: (conceptId: string) => void;
  onFocusNode: (conceptId: string) => void;
}

export function ActiveExpansionCard({
  target,
  libraryName,
  onClose,
  onOpenConcept,
  onFocusNode,
}: ActiveExpansionCardProps) {
  if (!target) return null;

  return (
    <aside
      className="w-[316px] max-w-[calc(100%-32px)] rounded-[10px] border-hairline bg-[var(--surface-elevated)] shadow-md overflow-hidden"
      data-testid="graph-expansion-card"
    >
      <div className="flex items-start justify-between gap-2 px-4 py-3 border-b-hairline bg-[var(--surface-panel)]">
        <div className="min-w-0">
          <p className="t-12 text-[var(--text-muted)]">
            {target.kind === "node" ? "概念详情" : "显式关系"}
          </p>
          <h3 className="t-16 font-semibold text-[var(--text-primary)] truncate">
            {target.kind === "node" ? target.node.name : target.edge.relation_display_name}
          </h3>
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="关闭信息卡">
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>

      {target.kind === "node" ? (
        <div className="p-4 space-y-3">
          {target.node.aliases.length > 0 ? (
            <div className="t-12 text-[var(--text-muted)]">
              别名：{target.node.aliases.join("、")}
            </div>
          ) : null}

          <div className="space-y-1">
            <div className="t-12 font-medium text-[var(--text-muted)]">简介</div>
            <p className="t-13 text-[var(--text-primary)]" data-testid="expansion-node-summary">
              {target.node.summary}
            </p>
          </div>

          <div className="space-y-1.5">
            <div className="t-12 font-medium text-[var(--text-muted)]">核心要点</div>
            <ul className="space-y-1.5" data-testid="expansion-node-keypoints">
              {target.node.key_points.slice(0, 3).map((point, index) => (
                <li
                  key={`${target.node.id}-kp-${index}`}
                  className="flex items-start gap-2 t-13 text-[var(--text-secondary)]"
                >
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--indigo-9)]" />
                  <span>{point}</span>
                </li>
              ))}
            </ul>
          </div>

          {target.node.tags.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {target.node.tags.map((tag) => (
                <Badge key={tag} tone="slate">
                  {tag}
                </Badge>
              ))}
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
            {target.node.note_path ? (
              <a
                href={buildObsidianOpenUrl(libraryName, target.node.note_path)}
                className="inline-flex h-7 items-center gap-1 rounded-[6px] border-hairline bg-[var(--surface-elevated)] px-2.5 t-12 font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] transition-colors duration-150 ease-out"
                title="在 Obsidian 打开"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span>Obsidian</span>
              </a>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="p-4 space-y-3">
          <div className="flex items-center gap-1.5 flex-wrap rounded-[6px] border-hairline bg-[var(--surface-panel)] px-2.5 py-2 t-13">
            <span className="font-medium text-[var(--text-primary)]">{target.sourceName}</span>
            <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
            <Badge tone="indigo">{target.edge.relation_display_name}</Badge>
            <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
            <span className="font-medium text-[var(--text-primary)]">{target.targetName}</span>
          </div>

          <div className="space-y-1">
            <div className="t-12 font-medium text-[var(--text-muted)]">成立依据</div>
            <p className="t-13 text-[var(--text-primary)]" data-testid="expansion-edge-rationale">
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
    </aside>
  );
}
