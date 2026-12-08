import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { formatLocalDateTime } from "@/lib/format-time";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";
import { Empty, Space, Spin, Tag, Timeline, Typography } from "antd";

export interface ConceptActivityTabProps {
  conceptId: string;
}

const EVENT_TYPE_META: Record<
  string,
  {
    label: string;
    color: "success" | "processing" | "warning" | "error" | "cyan" | "blue" | "default";
  }
> = {
  "concept.create": { label: "创建概念", color: "success" },
  "concept.created": { label: "创建概念", color: "success" },
  "concept.confirm": { label: "确认概念", color: "success" },
  "concept.update": { label: "更新概念", color: "blue" },
  "concept.updated": { label: "更新概念", color: "blue" },
  "concept.wiki_apply": { label: "应用百科草稿", color: "blue" },
  "concept.merged": { label: "3-Way 自动合并", color: "cyan" },
  "concept.auto_merged": { label: "3-Way 自动合并", color: "cyan" },
  auto_merged: { label: "3-Way 自动合并", color: "cyan" },
  "merge.auto": { label: "3-Way 自动合并", color: "cyan" },
  "proposal.created": { label: "发起变更申请", color: "processing" },
  "proposal.approved": { label: "批准变更申请", color: "success" },
  "proposal.rejected": { label: "驳回变更申请", color: "error" },
  "proposal.superseded": { label: "申请已过期", color: "warning" },
  "proposal.expired": { label: "申请已过期", color: "default" },
  "proposal.withdrawn": { label: "撤回变更申请", color: "default" },
};

const ACTIVITY_FIELD_LABELS: Record<string, string> = {
  name: "概念名",
  summary: "简介",
  key_points: "核心要点",
  aliases: "同义词",
  tags: "标签",
  properties: "自定义属性",
  evidence: "来源证据",
};

function getStringArray(payload: Record<string, unknown>, key: string): string[] {
  const val = payload[key];
  if (!Array.isArray(val)) return [];
  return val.filter((item): item is string => typeof item === "string" && item.length > 0);
}

/**
 * 概念详情 Tab 5「活动信息流」（ADR-090 / v2.0 M17）：
 * 由 `GET /api/concepts/:id/activity` 驱动时间线，友好呈现 3-Way 自动合并与提案生命周期事件。
 */
export function ConceptActivityTab({ conceptId }: ConceptActivityTabProps) {
  const activityQuery = useQuery({
    queryKey: queryKeys.conceptActivity(conceptId),
    queryFn: () => apiClient.getConceptActivity(conceptId),
  });

  if (activityQuery.isLoading) {
    return (
      <div className="flex justify-center py-10">
        <Spin />
      </div>
    );
  }

  if (activityQuery.isError) {
    return (
      <QueryErrorState
        error={activityQuery.error}
        onRetry={() => void activityQuery.refetch()}
        compact
      />
    );
  }

  const events = activityQuery.data?.events ?? [];
  if (events.length === 0) {
    return (
      <div className="py-8" data-testid="concept-activity-empty">
        <Empty description="暂无活动记录" />
      </div>
    );
  }

  return (
    <div className="pt-2" data-testid="concept-activity-tab">
      <Timeline
        items={events.map((ev) => {
          const meta = EVENT_TYPE_META[ev.event_type] ?? {
            label: ev.event_type,
            color: "default" as const,
          };
          const mergedFieldsRaw = getStringArray(ev.payload ?? {}, "merged_fields");
          const mergedFields =
            mergedFieldsRaw.length > 0
              ? mergedFieldsRaw
              : getStringArray(ev.payload ?? {}, "auto_merged_fields");
          const conflictFields = getStringArray(ev.payload ?? {}, "conflict_fields");
          return {
            key: ev.event_id,
            children: (
              <div className="space-y-1" data-testid="activity-event-item">
                <div className="flex flex-wrap items-center gap-2">
                  <Tag color={meta.color} style={{ marginInlineEnd: 0 }}>
                    {meta.label}
                  </Tag>
                  <Typography.Text strong>{ev.actor_display ?? ev.actor_user_id}</Typography.Text>
                  <Typography.Text type="secondary" className="micro">
                    {formatLocalDateTime(ev.created_at, { withSeconds: true })}
                  </Typography.Text>
                </div>
                <Typography.Paragraph className="m-0!">{ev.summary}</Typography.Paragraph>
                {mergedFields.length > 0 ? (
                  <Space size={[4, 4]} wrap>
                    <Typography.Text type="secondary">自动合并字段：</Typography.Text>
                    {mergedFields.map((field) => (
                      <Tag key={field} color="cyan">
                        {ACTIVITY_FIELD_LABELS[field] ?? field}
                      </Tag>
                    ))}
                  </Space>
                ) : null}
                {conflictFields.length > 0 ? (
                  <Space size={[4, 4]} wrap>
                    <Typography.Text type="secondary">涉及冲突字段：</Typography.Text>
                    {conflictFields.map((field) => (
                      <Tag key={field} color="warning">
                        {ACTIVITY_FIELD_LABELS[field] ?? field}
                      </Tag>
                    ))}
                  </Space>
                ) : null}
              </div>
            ),
          };
        })}
      />
    </div>
  );
}
