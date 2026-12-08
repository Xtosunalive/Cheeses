import { type RelationPreviewResponse, relationTypeDisplayName } from "@cheeses/shared";
import { Alert, Typography, theme } from "antd";
import { Info } from "lucide-react";

type PreviewRole = RelationPreviewResponse["affected_nodes"][number]["role"];

/** 受影响概念角色 → 中性业务标签（零黑话）。 */
const ROLE_LABELS: Record<PreviewRole, string> = {
  source: "源",
  target: "目标",
  source_neighbor: "源邻接",
  target_neighbor: "目标邻接",
  common_neighbor: "共同邻接",
};

export interface RelationPreviewCardProps {
  preview: RelationPreviewResponse;
  /** 拟写入边的关系类型展示名（由调用方按当前 Select 值解析）。 */
  relationTypeDisplayName: string;
  testId?: string;
}

/**
 * v3.0 M23 写入前 1 跳预览卡（纯展示，零回调零写入副作用）：
 * 拟新增边摘要 + 三类拦截/提示警示 + 受影响概念度数变化 + 1 跳既有边对照。
 */
export function RelationPreviewCard({
  preview,
  relationTypeDisplayName: proposedTypeName,
  testId = "relation-preview-card",
}: RelationPreviewCardProps) {
  const { token } = theme.useToken();
  const { proposed_edge } = preview;

  return (
    <div className="space-y-3" data-testid={testId}>
      <Typography.Text strong>
        若确认，将新增 1 条边：{proposed_edge.source_name} —{proposedTypeName}→{" "}
        {proposed_edge.target_name}
      </Typography.Text>

      {preview.would_create_cycle ? (
        <Alert
          type="error"
          showIcon
          title="层级关系将成环，落盘将被拦截"
          data-testid="preview-alert-cycle"
        />
      ) : null}
      {preview.already_exists ? (
        <Alert type="info" showIcon title="该关系已存在" data-testid="preview-alert-exists" />
      ) : null}
      {!preview.relation_type_allowed ? (
        <Alert
          type="error"
          showIcon
          title="该关系类型不可用于建议落盘"
          data-testid="preview-alert-forbidden"
        />
      ) : null}

      <div className="space-y-1.5">
        <Typography.Text type="secondary">受影响概念</Typography.Text>
        <div
          className="space-y-1 rounded-lg p-2.5"
          style={{
            background: token.colorBgLayout,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          {preview.affected_nodes.map((node) => (
            <div
              key={`${node.role}-${node.concept_id}`}
              className="flex items-center justify-between gap-2"
              data-testid={`preview-node-${node.concept_id}`}
            >
              <span className="min-w-0 truncate">
                <Typography.Text type="secondary">{ROLE_LABELS[node.role]}：</Typography.Text>
                {node.name}
              </span>
              <span className="tabular-nums" style={{ color: token.colorTextTertiary }}>
                {node.delta_degree > 0
                  ? `连接 ${node.existing_degree}（+${node.delta_degree}）`
                  : `连接 ${node.existing_degree}`}
              </span>
            </div>
          ))}
        </div>
      </div>

      {preview.one_hop_edges.length > 0 ? (
        <div className="space-y-1.5">
          <Typography.Text type="secondary">1 跳关系预览</Typography.Text>
          <div
            className="space-y-1 rounded-lg p-2.5"
            style={{
              background: token.colorBgLayout,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            {preview.one_hop_edges.map((edge) => {
              const key = `${edge.source_id}|${edge.target_id}|${edge.relation_type}`;
              return (
                <div key={key} className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate">
                    {edge.source_name} —{relationTypeDisplayName(edge.relation_type)}→{" "}
                    {edge.target_name}
                  </span>
                  <Typography.Text type={edge.is_new ? undefined : "secondary"}>
                    {edge.is_new ? "新增" : "既有"}
                  </Typography.Text>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="flex items-center gap-1.5" style={{ color: token.colorTextTertiary }}>
        <Info aria-hidden="true" />
        <Typography.Text type="secondary">预览为只读操作，零写入副作用</Typography.Text>
      </div>
    </div>
  );
}
