import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { summarizeRebuild, summarizeScanCleanup } from "@/lib/scan-summary";
import { toast } from "@/lib/toast";
import { ClearOutlined, ReloadOutlined } from "@ant-design/icons";
import type { AuditLogCategoryFilter, AuditLogItem, AuditLogsResponse } from "@cheeses/shared";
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
import { AiModelRow } from "./AiModelRow";

/**
 * 设置 → 模型、MCP 与日志（契约 07 §1.2 / ADR-054①）：
 * 卡 1 三任务模型行（`.env` 脱敏状态 + 连通测试，0 明文密钥、绝不静默回落）；
 * 卡 3 统一「运行与审计流水」（文件同步 + AI/PII/MCP 合一查询、保留天数、兜底
 * 「立即校准｜重建搜索索引」——自顶栏退役的同步入口在此收口）。
 * 卡 2「本机 MCP 只读接入」按 ADR-054/v1.0 范围归 M10，本期不渲染。
 */

const AI_STATUS_STALE_TIME_MS = 15_000;
const AUDIT_STALE_TIME_MS = 10_000;

const RETENTION_OPTIONS = [1, 7, 30, 90, 180, 365, 730, 1095, 1825, 3650];

/** sync 条目 operation 即触发方式，沿用退役胶囊的触发文案映射（随迁不改语义）。 */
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

/** 自退役胶囊随迁的紧凑时钟格式（HH:mm:ss，非法 ISO 原样回显）。 */
function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function AuditLogRow({ item }: { item: AuditLogItem }) {
  const { token } = theme.useToken();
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

export function ModelsMcpPanel() {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();
  const [category, setCategory] = useState<AuditLogCategoryFilter>("all");
  const [rebuildConfirmOpen, setRebuildConfirmOpen] = useState(false);

  const aiStatusQuery = useQuery({
    queryKey: queryKeys.aiStatus,
    queryFn: apiClient.getAiStatus,
    staleTime: AI_STATUS_STALE_TIME_MS,
  });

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

  const models = aiStatusQuery.data?.models ?? [];
  const auditItems = auditQuery.data?.items ?? [];

  return (
    <div className="space-y-4" data-testid="settings-models-panel">
      {/* 卡 1：AI 模型配置（按任务分配，读取 .env，0 明文密钥） */}
      <Card
        size="small"
        title="AI 模型配置（按任务分配，读取环境变量，零明文密钥）"
        data-testid="ai-models-card"
      >
        {aiStatusQuery.isLoading ? (
          <div className="flex justify-center py-6">
            <Spin />
          </div>
        ) : aiStatusQuery.isError ? (
          <QueryErrorState
            error={aiStatusQuery.error}
            onRetry={() => void aiStatusQuery.refetch()}
            compact
          />
        ) : (
          <div className="space-y-2">
            {models.map((slot) => (
              <AiModelRow key={slot.task} slot={slot} />
            ))}
          </div>
        )}
      </Card>

      {/* 卡 2「本机 MCP 只读接入与可答性预检试测」归 M10（ADR-054 / v1.0 §2.3），本期不渲染 */}

      {/* 卡 3：统一运行与审计流水（文件同步 + AI/PII/MCP 合一，不记正文） */}
      <Card
        size="small"
        title="运行与审计流水（文件同步 + AI / PII / MCP 统一查询，不记录正文）"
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
