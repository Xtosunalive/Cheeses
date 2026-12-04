import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { summarizeRebuild, summarizeScanCleanup } from "@/lib/scan-summary";
import { toast } from "@/lib/toast";
import { ClearOutlined, ReloadOutlined } from "@ant-design/icons";
import type { AuditLogCategoryFilter, AuditLogItem } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  Card,
  List,
  Popconfirm,
  Segmented,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
  theme,
} from "antd";
import { useState } from "react";

/**
 * 设置 → 运行日志（ADR-056 单职责独立子页）：
 * 统一承载文件同步与 AI/PII/MCP 审计流水、保留天数调整，以及兜底「立即校准｜重建搜索索引」。
 */

const AUDIT_STALE_TIME_MS = 10_000;
const RETENTION_OPTIONS = [1, 7, 30, 90, 180, 365, 730, 1095, 1825, 3650];

const TRIGGER_LABELS: Record<string, string> = {
  boot: "启动同步",
  watcher: "自动同步",
  manual_calibrate: "手动校准",
  blacklist_change: "排除目录变更",
};

const AI_OPERATION_LABELS: Record<string, string> = {
  discovery: "语义发现",
  clustering: "同义归并",
  wiki: "综述起草",
  check_readiness: "MCP 连接探测",
  check_answerable: "MCP 可答性预检",
  search_concepts: "MCP 概念搜索",
  get_concept: "MCP 概念详情",
  get_concept_relations: "MCP 概念关系",
  get_concept_evidence: "MCP 出处证据",
  get_source_excerpt: "MCP 原文片段",
  http_gate_origin: "MCP 来源拦截",
  http_gate_auth: "MCP 令牌拦截",
};

const CATEGORY_FILTER_OPTIONS: Array<{
  label: string;
  value: AuditLogCategoryFilter;
}> = [
  { label: "全部", value: "all" },
  { label: "同步", value: "sync" },
  { label: "AI", value: "llm_call" },
  { label: "PII", value: "pii_event" },
  { label: "MCP", value: "mcp_query" },
];

const CATEGORY_LABELS: Record<AuditLogItem["category"], string> = {
  sync: "同步",
  llm_call: "AI",
  pii_event: "PII",
  mcp_query: "MCP",
};

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function AuditLogRow({ item }: { item: AuditLogItem }) {
  const label =
    item.source === "sync"
      ? (TRIGGER_LABELS[item.operation] ?? item.operation)
      : (AI_OPERATION_LABELS[item.operation] ?? item.operation);

  return (
    <List.Item className="px-0! py-1.5!" data-testid="audit-log-item" data-category={item.category}>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <Space size={6} className="min-w-0">
            <Badge
              status={item.status === "ok" || item.status === "success" ? "success" : "error"}
              aria-hidden="true"
            />
            <Tag style={{ marginInlineEnd: 0 }}>{CATEGORY_LABELS[item.category]}</Tag>
            <Typography.Text className="min-w-0 truncate">{label}</Typography.Text>
          </Space>
          <Typography.Text type="secondary" className="tabular-nums">
            {formatClock(item.created_at)}
          </Typography.Text>
        </div>
        <Typography.Paragraph
          className="mb-0!"
          type="secondary"
          ellipsis={{ tooltip: { title: item.summary } }}
        >
          {item.summary}
        </Typography.Paragraph>
      </div>
    </List.Item>
  );
}

export function LogsPanel() {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();
  const [category, setCategory] = useState<AuditLogCategoryFilter>("all");
  const [rebuildConfirmOpen, setRebuildConfirmOpen] = useState(false);

  const securityQuery = useQuery({
    queryKey: queryKeys.securitySettings,
    queryFn: apiClient.getSecuritySettings,
    staleTime: 30_000,
  });

  const auditQuery = useQuery({
    queryKey: queryKeys.auditLogs({ category, limit: 50 }),
    queryFn: () => apiClient.getAuditLogs({ category, limit: 50 }),
    staleTime: AUDIT_STALE_TIME_MS,
  });

  const calibrateMutation = useMutation({
    mutationFn: apiClient.scanLibrary,
    onSuccess: async (res) => {
      const summary = summarizeScanCleanup(res);
      if (summary.level === "warning") {
        toast.warning(summary.text);
      } else {
        toast.info(summary.text);
      }
      await queryClient.invalidateQueries({ queryKey: queryKeys.systemStatus });
      await queryClient.invalidateQueries({ queryKey: ["audit-logs"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "校准失败，请重试。");
    },
  });

  const rebuildMutation = useMutation({
    mutationFn: apiClient.rebuildIndex,
    onSuccess: async (res) => {
      const summary = summarizeRebuild(res);
      if (summary.level === "warning") {
        toast.warning(summary.text);
      } else {
        toast.info(summary.text);
      }
      setRebuildConfirmOpen(false);
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "重建索引失败，请重试。");
    },
  });

  const retentionMutation = useMutation({
    mutationFn: (days: number) => apiClient.updateAuditRetention({ audit_retention_days: days }),
    onSuccess: async (res) => {
      queryClient.setQueryData(queryKeys.securitySettings, res);
      await queryClient.invalidateQueries({ queryKey: ["audit-logs"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "调整保留天数失败，请重试。");
    },
  });

  const auditItems = auditQuery.data?.items ?? [];

  return (
    <div className="space-y-4" data-testid="settings-logs-panel">
      <Card
        size="small"
        data-testid="audit-logs-panel"
        extra={
          <Space size={4} wrap>
            <Button
              type="link"
              size="small"
              className="px-1!"
              icon={<ClearOutlined aria-hidden="true" />}
              loading={calibrateMutation.isPending}
              onClick={() => calibrateMutation.mutate()}
              data-testid="action-calibrate"
            >
              立即校准
            </Button>
            <Popconfirm
              title="确认重建本地搜索索引？"
              description="将重建概念、关系与文档的全文检索索引，原文不会被改动。"
              okText="重建"
              cancelText="取消"
              open={rebuildConfirmOpen}
              onOpenChange={setRebuildConfirmOpen}
              okButtonProps={{ loading: rebuildMutation.isPending }}
              onConfirm={() => rebuildMutation.mutate()}
            >
              <Button
                type="link"
                size="small"
                className="px-1!"
                icon={<ReloadOutlined aria-hidden="true" />}
                loading={rebuildMutation.isPending}
                data-testid="action-rebuild-index"
              >
                重建搜索索引
              </Button>
            </Popconfirm>
          </Space>
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
          <Segmented<AuditLogCategoryFilter>
            size="small"
            value={category}
            onChange={(value) => setCategory(value)}
            options={CATEGORY_FILTER_OPTIONS}
            data-testid="audit-category-filter"
          />
          <Space size={6}>
            <Typography.Text type="secondary">保留</Typography.Text>
            <Select
              size="small"
              value={securityQuery.data?.audit_retention_days ?? 90}
              onChange={(days) => retentionMutation.mutate(days)}
              options={RETENTION_OPTIONS.map((days) => ({
                value: days,
                label: `${days} 天`,
              }))}
              style={{ width: 104 }}
              loading={retentionMutation.isPending}
              aria-label="审计流水保留天数"
              data-testid="audit-retention-select"
            />
          </Space>
        </div>

        {auditQuery.isLoading ? (
          <div className="flex justify-center py-6">
            <Spin />
          </div>
        ) : auditQuery.isError ? (
          <QueryErrorState
            error={auditQuery.error}
            onRetry={() => void auditQuery.refetch()}
            compact
          />
        ) : auditItems.length === 0 ? (
          <div
            className="rounded-[6px] px-3 py-5 text-center"
            style={{
              background: token.colorFillQuaternary,
              color: token.colorTextTertiary,
            }}
            data-testid="audit-logs-empty"
          >
            暂无运行记录
          </div>
        ) : (
          <div className="max-h-[420px] overflow-y-auto" data-testid="audit-logs-list">
            <List
              size="small"
              split
              dataSource={auditItems}
              rowKey={(item) => `${item.source}-${item.id}`}
              renderItem={(item) => <AuditLogRow item={item} />}
            />
          </div>
        )}
      </Card>
    </div>
  );
}
