import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import type { GovernanceCleanupItem, GovernanceCleanupKind } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Button, Drawer, Empty, Select, Spin, Tag, Tooltip, Typography, theme } from "antd";
import { RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

export interface CleanupListDrawerProps {
  open: boolean;
  onClose: () => void;
  /** 点击「去处理」直达概念详情页进行原地修复（复用既有写权限分级）。 */
  onOpenCertified: (conceptId: string) => void;
}

const CLEANUP_KIND_ORDER: ReadonlyArray<GovernanceCleanupKind> = [
  "missing_summary",
  "missing_evidence",
  "isolated_node",
  "stale_updated",
  "isolated_subgraph",
];

const CLEANUP_KIND_LABELS: Record<GovernanceCleanupKind, string> = {
  missing_summary: "缺简介",
  missing_evidence: "缺证据",
  isolated_node: "孤立点",
  stale_updated: "久未更新",
  isolated_subgraph: "碎片子图",
};

/**
 * 规则治理清理清单抽屉（v3.0 M24 / AC-R2-12）：
 * 按 5 类确定性规则只读扫描（缺简介 / 缺证据 / 孤立点 / 久未更新 / 碎片子图），
 * 「去处理」直达概念详情原地编辑或处理，零新增写端点。
 */
export function CleanupListDrawer({ open, onClose, onOpenCertified }: CleanupListDrawerProps) {
  const { token } = theme.useToken();
  const [sessionNonce, setSessionNonce] = useState(0);
  const [selectedKind, setSelectedKind] = useState<GovernanceCleanupKind | undefined>(undefined);

  useEffect(() => {
    if (open) {
      setSessionNonce((n) => n + 1);
      setSelectedKind(undefined);
    }
  }, [open]);

  const cleanupQuery = useQuery({
    queryKey: ["assist-cleanup-list"],
    queryFn: () => apiClient.fetchCleanupList(),
    enabled: open,
  });

  const items = cleanupQuery.data?.items ?? [];

  const filteredItems = useMemo(
    () => (selectedKind ? items.filter((item) => item.kind === selectedKind) : items),
    [items, selectedKind],
  );

  const grouped = useMemo(() => {
    const byKind = new Map<GovernanceCleanupKind, GovernanceCleanupItem[]>();
    for (const kind of CLEANUP_KIND_ORDER) {
      byKind.set(kind, []);
    }
    for (const item of filteredItems) {
      byKind.get(item.kind)?.push(item);
    }
    return CLEANUP_KIND_ORDER.map((kind) => ({
      kind,
      label: CLEANUP_KIND_LABELS[kind],
      items: byKind.get(kind) ?? [],
    })).filter((section) => section.items.length > 0);
  }, [filteredItems]);

  const handleJumpFix = (conceptId: string) => {
    onClose();
    onOpenCertified(conceptId);
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="清理清单"
      size={680}
      destroyOnHidden
      extra={
        <Tooltip title="重新扫描" trigger={["hover", "focus"]}>
          <Button
            type="text"
            size="small"
            aria-label="重新扫描"
            icon={<RefreshCw aria-hidden="true" />}
            loading={cleanupQuery.isFetching}
            onClick={() => void cleanupQuery.refetch()}
            data-testid="btn-refresh-cleanup"
          />
        </Tooltip>
      }
    >
      <div key={sessionNonce} className="space-y-4" data-testid="cleanup-list-drawer">
        {cleanupQuery.isLoading ? (
          <div className="flex justify-center py-12" data-testid="cleanup-loading">
            <Spin />
          </div>
        ) : cleanupQuery.isError ? (
          <QueryErrorState
            error={cleanupQuery.error}
            onRetry={() => void cleanupQuery.refetch()}
            compact
            testId="cleanup-scan-error"
          />
        ) : items.length === 0 ? (
          <Empty description="暂无待清理项" data-testid="cleanup-empty" />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Select<GovernanceCleanupKind>
                size="small"
                allowClear
                value={selectedKind}
                onChange={(val) => setSelectedKind(val ?? undefined)}
                placeholder="全部类别"
                options={CLEANUP_KIND_ORDER.map((kind) => ({
                  value: kind,
                  label: CLEANUP_KIND_LABELS[kind],
                }))}
                className="min-w-[136px]"
                popupMatchSelectWidth={false}
                aria-label="按类别筛选"
                data-testid="cleanup-kind-filter"
              />
              <Typography.Text
                type="secondary"
                className="tabular-nums"
                data-testid="cleanup-total-count"
              >
                {filteredItems.length}
              </Typography.Text>
            </div>

            {grouped.length === 0 ? (
              <Empty description="当前类别下暂无待清理项" data-testid="cleanup-filtered-empty" />
            ) : (
              grouped.map((section) => (
                <section
                  key={section.kind}
                  className="space-y-2"
                  data-testid={`cleanup-section-${section.kind}`}
                >
                  <div className="flex items-center gap-2">
                    <Typography.Text strong>{section.label}</Typography.Text>
                    <Typography.Text type="secondary" className="tabular-nums">
                      {section.items.length}
                    </Typography.Text>
                  </div>
                  <div className="space-y-2">
                    {section.items.map((item) => (
                      <div
                        key={`${item.kind}:${item.concept_id}`}
                        className="flex items-start justify-between gap-3 rounded-lg p-3"
                        style={{ border: `1px solid ${token.colorBorderSecondary}` }}
                        data-testid="cleanup-item-row"
                        data-cleanup-kind={item.kind}
                        data-concept-id={item.concept_id}
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Tag style={{ marginInlineEnd: 0 }}>
                              {CLEANUP_KIND_LABELS[item.kind]}
                            </Tag>
                            <Typography.Text strong className="truncate!">
                              {item.name}
                            </Typography.Text>
                          </div>
                          <Typography.Text type="secondary" className="block">
                            {item.detail}
                          </Typography.Text>
                        </div>
                        <Button
                          type="link"
                          size="small"
                          className="shrink-0"
                          onClick={() => handleJumpFix(item.concept_id)}
                          data-testid={`btn-cleanup-fix-${item.kind}-${item.concept_id}`}
                        >
                          去处理
                        </Button>
                      </div>
                    ))}
                  </div>
                </section>
              ))
            )}
          </>
        )}
      </div>
    </Drawer>
  );
}
