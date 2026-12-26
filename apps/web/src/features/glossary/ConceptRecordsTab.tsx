import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { formatLocalDateTime } from "@/lib/format-time";
import { queryKeys } from "@/lib/query-keys";
import type { ConceptDriftStatus } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import {
  Descriptions,
  Empty,
  Segmented,
  Space,
  Spin,
  Tag,
  Timeline,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { useState } from "react";

export interface ConceptRecordsTabProps {
  readonly conceptId: string;
}

type RecordsScope = "all" | "activity" | "observability";

const EVENT_TYPE_LABELS: Record<string, string> = {
  "concept.create": "创建概念",
  "concept.created": "创建概念",
  "concept.confirm": "确认概念",
  "concept.update": "更新概念",
  "concept.updated": "更新概念",
  "concept.evidence.refresh": "同步来源引用",
  "concept.evidence_refresh": "同步来源引用",
  "concept.wiki_apply": "应用百科草稿",
  "concept.merged": "3-Way 自动合并",
  "concept.auto_merged": "3-Way 自动合并",
  auto_merged: "3-Way 自动合并",
  "merge.auto": "3-Way 自动合并",
  "proposal.created": "发起变更申请",
  "proposal.approved": "批准变更申请",
  "proposal.rejected": "驳回变更申请",
  "proposal.superseded": "申请已过期",
  "proposal.expired": "申请已过期",
  "proposal.withdrawn": "撤回变更申请",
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

const DRIFT_STATUS_TEXT: Record<ConceptDriftStatus, string> = {
  synced: "来源同步正常",
  drifted: "部分来源有改动",
  missing: "部分来源已缺失",
  no_source: "无关联来源文档",
};

function getStringArray(payload: Record<string, unknown>, key: string): string[] {
  const val = payload[key];
  if (!Array.isArray(val)) return [];
  return val.filter((item): item is string => typeof item === "string" && item.length > 0);
}

function StatusDotText({
  dotColor,
  text,
  testId,
}: {
  readonly dotColor: string;
  readonly text: string;
  readonly testId?: string;
}) {
  return (
    <span className="inline-flex items-center gap-1.5" data-testid={testId}>
      <span
        aria-hidden="true"
        style={{
          display: "inline-block",
          width: 6,
          height: 6,
          borderRadius: "50%",
          backgroundColor: dotColor,
        }}
      />
      <span>{text}</span>
    </span>
  );
}

function ObservabilitySection({ conceptId }: { readonly conceptId: string }) {
  const { token } = theme.useToken();
  const obsQuery = useQuery({
    queryKey: queryKeys.conceptObservability(conceptId),
    queryFn: () => apiClient.getConceptObservability(conceptId),
  });

  if (obsQuery.isLoading) {
    return (
      <div className="flex justify-center py-6">
        <Spin />
      </div>
    );
  }
  if (obsQuery.isError || !obsQuery.data) {
    return (
      <QueryErrorState error={obsQuery.error} onRetry={() => void obsQuery.refetch()} compact />
    );
  }

  const obs = obsQuery.data;
  const driftDotColor =
    obs.drift_status === "synced"
      ? token.colorSuccess
      : obs.drift_status === "drifted"
        ? token.colorWarning
        : obs.drift_status === "missing"
          ? token.colorError
          : token.colorTextQuaternary;

  return (
    <div data-testid="concept-observability-tab">
      <Descriptions bordered column={2} size="small">
        <Descriptions.Item label="来源状态">
          <StatusDotText
            dotColor={driftDotColor}
            text={DRIFT_STATUS_TEXT[obs.drift_status]}
            testId="obs-drift-status"
          />
        </Descriptions.Item>
        <Descriptions.Item label="变动文档数">
          <span data-testid="obs-drifted-count">{obs.drifted_doc_count}</span>
        </Descriptions.Item>
        <Descriptions.Item label="敏感信息标记">
          <StatusDotText
            dotColor={obs.pii_tagged ? token.colorWarning : token.colorTextQuaternary}
            text={obs.pii_tagged ? "命中敏感信息" : "未命中"}
          />
        </Descriptions.Item>
        <Descriptions.Item label="MCP 开放状态">
          <Tooltip
            title={
              obs.mcp_accessible
                ? "该概念归属的全部知识域均已在「设置 → MCP」开放。"
                : "仅当概念归属非默认自定义知识域且所属域全部开放时，才对 MCP 开放。"
            }
          >
            <StatusDotText
              dotColor={obs.mcp_accessible ? token.colorPrimary : token.colorTextQuaternary}
              text={obs.mcp_accessible ? "已对 MCP 开放" : "未开放"}
            />
          </Tooltip>
        </Descriptions.Item>
        <Descriptions.Item label="引用文档数">
          <span data-testid="obs-evidence-doc-count">{obs.evidence_doc_count}</span>
        </Descriptions.Item>
        <Descriptions.Item label="最近更新时间">
          {obs.updated_at ? formatLocalDateTime(obs.updated_at, { withSeconds: true }) : "未知"}
        </Descriptions.Item>
        <Descriptions.Item label="创建者">
          {obs.created_by_display ?? obs.created_by_user_id ?? "系统 / 未知"}
        </Descriptions.Item>
        <Descriptions.Item label="最近修改者">
          {obs.updated_by_display ?? obs.updated_by_user_id ?? "系统 / 未知"}
        </Descriptions.Item>
      </Descriptions>
    </div>
  );
}

function ActivitySection({ conceptId }: { readonly conceptId: string }) {
  const activityQuery = useQuery({
    queryKey: queryKeys.conceptActivity(conceptId),
    queryFn: () => apiClient.getConceptActivity(conceptId),
  });

  if (activityQuery.isLoading) {
    return (
      <div className="flex justify-center py-6">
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
      <div className="py-6" data-testid="concept-activity-empty">
        <Empty description="暂无变更记录" />
      </div>
    );
  }

  return (
    <div data-testid="concept-activity-tab">
      <Timeline
        items={events.map((ev) => {
          const label = EVENT_TYPE_LABELS[ev.event_type] ?? ev.event_type;
          const summaryText =
            ev.summary === ev.event_type || ev.summary === label ? "" : ev.summary;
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
                  <Tag style={{ marginInlineEnd: 0 }}>{label}</Tag>
                  <Typography.Text strong>{ev.actor_display ?? ev.actor_user_id}</Typography.Text>
                  <Typography.Text type="secondary" className="micro">
                    {formatLocalDateTime(ev.created_at, { withSeconds: true })}
                  </Typography.Text>
                </div>
                {summaryText ? (
                  <Typography.Paragraph className="m-0!">{summaryText}</Typography.Paragraph>
                ) : null}
                {mergedFields.length > 0 ? (
                  <Space size={[4, 4]} wrap>
                    <Typography.Text type="secondary">自动合并字段：</Typography.Text>
                    {mergedFields.map((field) => (
                      <Tag key={field}>{ACTIVITY_FIELD_LABELS[field] ?? field}</Tag>
                    ))}
                  </Space>
                ) : null}
                {conflictFields.length > 0 ? (
                  <Space size={[4, 4]} wrap>
                    <Typography.Text type="secondary">涉及冲突字段：</Typography.Text>
                    {conflictFields.map((field) => (
                      <Tag key={field}>{ACTIVITY_FIELD_LABELS[field] ?? field}</Tag>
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

/**
 * 概念详情 Tab 6「记录」（v3.11 W1 / ADR-133 / AC-R6-07）：
 * 合并原「动态（ConceptActivityTab）」与「数据观测（ConceptObservabilityTab）」，
 * 零彩底状态 Tag（全面改用 6px 状态点 + 中性文字与无色 Tag）。
 */
export function ConceptRecordsTab({ conceptId }: ConceptRecordsTabProps) {
  const [scope, setScope] = useState<RecordsScope>("all");

  return (
    <div className="space-y-4 pt-2" data-testid="concept-records-tab">
      <Segmented
        size="small"
        value={scope}
        onChange={(v) => setScope(v as RecordsScope)}
        options={[
          { label: "全部", value: "all" },
          { label: "变更", value: "activity" },
          { label: "状态", value: "observability" },
        ]}
        data-testid="concept-records-scope"
      />
      {scope === "all" || scope === "observability" ? (
        <ObservabilitySection conceptId={conceptId} />
      ) : null}
      {scope === "all" || scope === "activity" ? <ActivitySection conceptId={conceptId} /> : null}
    </div>
  );
}
