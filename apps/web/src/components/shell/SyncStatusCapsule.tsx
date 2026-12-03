import { BlacklistManageModal } from "@/features/documents/BlacklistManageModal";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { summarizeRebuild, summarizeScanCleanup } from "@/lib/scan-summary";
import { toast } from "@/lib/toast";
import { CalendarOutlined, ClearOutlined, StopOutlined } from "@ant-design/icons";
import type { SyncLogEntry } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, List, Popconfirm, Popover, Space, Tooltip, Typography, theme } from "antd";
import { useState } from "react";

const TRIGGER_LABELS: Record<SyncLogEntry["trigger"], string> = {
  boot: "启动同步",
  watcher: "自动同步",
  manual_calibrate: "手动校准",
  blacklist_change: "黑名单变更",
};

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "尚未同步";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const y = date.getFullYear();
  const m = pad2(date.getMonth() + 1);
  const d = pad2(date.getDate());
  return `${y}-${m}-${d} ${formatClock(iso)}`;
}

function SyncLogItem({ entry }: { entry: SyncLogEntry }) {
  return (
    <List.Item className="px-0! py-1.5!" data-testid="sync-log-item">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <Badge
            status={entry.status === "ok" ? "success" : "error"}
            text={TRIGGER_LABELS[entry.trigger]}
          />
          <Typography.Text type="secondary" className="tabular-nums">
            {formatClock(entry.started_at)}
          </Typography.Text>
          <Typography.Text type="secondary" className="tabular-nums">
            {entry.duration_ms} ms
          </Typography.Text>
        </div>
        <Typography.Paragraph
          className="mb-0!"
          type="secondary"
          ellipsis={{ tooltip: { title: entry.summary } }}
        >
          {entry.summary}
        </Typography.Paragraph>
      </div>
    </List.Item>
  );
}

/**
 * 顶栏自动同步胶囊（ADR-037 / 剧本 8 ③）：Badge 状态点 + 监听状态文案触发器，
 * Popover 展开同步流水（sync_logs 最近事件）与兜底维护操作
 * （立即校准 / 目录黑名单 / 重建搜索索引）。撤除旧顶栏手动扫描/重建按钮。
 */
export function SyncStatusCapsule() {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [blacklistOpen, setBlacklistOpen] = useState(false);
  const [popconfirmOpen, setPopconfirmOpen] = useState(false);

  const statusQuery = useQuery({
    queryKey: queryKeys.systemStatus,
    queryFn: apiClient.getSystemStatus,
  });

  const status = statusQuery.data;
  const watcherEnabled = status?.watcher_enabled ?? false;
  const lastEvent = status?.recent_sync_events?.[0] ?? null;
  const lastFailed = lastEvent?.status === "error";

  const calibrateMutation = useMutation({
    mutationKey: ["library", "scan"],
    mutationFn: apiClient.scanLibrary,
    onSuccess: async (res) => {
      const summary = summarizeScanCleanup(res);
      if (summary.level === "warning") {
        toast.warning(summary.text);
      } else {
        toast.info(summary.text);
      }
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "校准失败，请重试。");
    },
  });

  const rebuildMutation = useMutation({
    mutationKey: ["library", "rebuild"],
    mutationFn: apiClient.rebuildIndex,
    onSuccess: async (res) => {
      const summary = summarizeRebuild(res);
      if (summary.level === "warning") {
        toast.warning(summary.text);
      } else {
        toast.info(summary.text);
      }
      setPopconfirmOpen(false);
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "重建索引失败，请重试。");
    },
  });

  const triggerLabel = watcherEnabled ? "自动同步中" : "监听已暂停";

  const popoverContent = (
    <div className="w-[360px] space-y-3" data-testid="sync-capsule">
      <div className="flex items-center justify-between gap-2">
        <Space size={6}>
          <Badge
            status={watcherEnabled ? "processing" : "default"}
            text={
              <Typography.Text strong>
                {watcherEnabled ? "实时监听已开启" : "实时监听已暂停"}
              </Typography.Text>
            }
          />
        </Space>
        <Tooltip title="最近一次同步入库时间">
          <Typography.Text type="secondary" className="tabular-nums">
            <CalendarOutlined aria-hidden="true" /> {formatDateTime(status?.last_synced_at ?? null)}
          </Typography.Text>
        </Tooltip>
      </div>

      <div
        className="max-h-[264px] overflow-y-auto"
        style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
      >
        {(status?.recent_sync_events?.length ?? 0) === 0 ? (
          <div className="py-4 text-center">
            <span style={{ color: token.colorTextTertiary }}>暂无同步记录</span>
          </div>
        ) : (
          <List
            size="small"
            split
            dataSource={status?.recent_sync_events ?? []}
            rowKey={(entry) => entry.id}
            renderItem={(entry) => <SyncLogItem entry={entry} />}
          />
        )}
      </div>

      <Space wrap separator={<span style={{ color: token.colorBorder }}>|</span>} size={4}>
        <Button
          type="link"
          size="small"
          icon={<ClearOutlined aria-hidden="true" />}
          loading={calibrateMutation.isPending}
          onClick={() => calibrateMutation.mutate()}
          data-testid="action-calibrate"
        >
          立即校准
        </Button>
        <Button
          type="link"
          size="small"
          icon={<StopOutlined aria-hidden="true" />}
          onClick={() => {
            setOpen(false);
            setBlacklistOpen(true);
          }}
          data-testid="action-open-blacklist"
        >
          目录黑名单…
        </Button>
        <Popconfirm
          title="确认重建本地搜索索引？"
          description="将重建概念、关系与文档的全文检索索引，原文不会被改动。"
          okText="重建"
          cancelText="取消"
          open={popconfirmOpen}
          onOpenChange={setPopconfirmOpen}
          okButtonProps={{ loading: rebuildMutation.isPending }}
          onConfirm={() => rebuildMutation.mutate()}
        >
          <Button
            type="link"
            size="small"
            danger={false}
            loading={rebuildMutation.isPending}
            data-testid="action-rebuild-index"
          >
            重建搜索索引
          </Button>
        </Popconfirm>
      </Space>
    </div>
  );

  return (
    <>
      <Popover
        content={popoverContent}
        trigger="click"
        placement="bottomRight"
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) {
            void statusQuery.refetch();
          }
        }}
      >
        <Button
          type="text"
          size="small"
          className="px-2!"
          data-testid="sync-capsule-trigger"
          aria-label={`同步状态：${triggerLabel}`}
        >
          <Badge
            status={lastFailed ? "error" : watcherEnabled ? "processing" : "default"}
            text={
              <span className="whitespace-nowrap" style={{ color: token.colorTextSecondary }}>
                {triggerLabel}
              </span>
            }
          />
        </Button>
      </Popover>

      <BlacklistManageModal open={blacklistOpen} onClose={() => setBlacklistOpen(false)} />
    </>
  );
}
