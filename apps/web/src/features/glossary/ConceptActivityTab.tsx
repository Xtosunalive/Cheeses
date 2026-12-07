import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";
import { Empty, Spin, Tag, Timeline, Typography } from "antd";

export interface ConceptActivityTabProps {
  conceptId: string;
}

/**
 * 概念详情 Tab 5「活动信息流」（ADR-090）：
 * 由 `GET /api/concepts/:id/activity` 驱动时间线。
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
        items={events.map((ev) => ({
          key: ev.event_id,
          children: (
            <div className="space-y-0.5" data-testid="activity-event-item">
              <div className="flex flex-wrap items-center gap-2">
                <Tag style={{ marginInlineEnd: 0 }}>{ev.event_type}</Tag>
                <Typography.Text strong>{ev.actor_display ?? ev.actor_user_id}</Typography.Text>
                <Typography.Text type="secondary" className="micro">
                  {ev.created_at}
                </Typography.Text>
              </div>
              <Typography.Paragraph className="m-0!">{ev.summary}</Typography.Paragraph>
            </div>
          ),
        }))}
      />
    </div>
  );
}
