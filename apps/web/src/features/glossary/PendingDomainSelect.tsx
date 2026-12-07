import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";
import { Select, Typography, theme } from "antd";

export interface PendingDomainSelectProps {
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  /** 宿主节标题已承载「所属知识域」时关闭内置标签（页面右侧栏），避免标题重复。 */
  showLabel?: boolean;
}

/**
 * 待确认概念确认表单的「所属知识域」（v2.0 `M17` 增补，`ADR-095` ④）：
 * 预填读侧推导的建议域，可改选或清空（清空落默认域，落盘归属仍由确认动作裁决）。
 */
export function PendingDomainSelect({
  value,
  onChange,
  disabled = false,
  showLabel = true,
}: PendingDomainSelectProps) {
  const { token } = theme.useToken();
  const domainsQuery = useQuery({
    queryKey: queryKeys.domains,
    queryFn: apiClient.listDomains,
    staleTime: 30_000,
  });
  const domains = domainsQuery.data?.domains ?? [];
  // 预填值对应的知识域尚未加载、列表加载失败或已被删除时的兜底呈现（不向用户裸露底层标识）：
  // 加载期显占位文案；加载失败显失败提示；加载成功后仍不在列表的（域已删除）显固定文案以便用户识别并移除
  const knownIds = new Set(domains.map((domain) => domain.id));
  const fallbackLabel = domainsQuery.isPending
    ? "加载中…"
    : domainsQuery.isError
      ? "知识域加载失败"
      : "已删除的知识域";
  const fallbackOptions = value
    .filter((id) => !knownIds.has(id))
    .map((id) => ({ value: id, label: fallbackLabel }));

  return (
    <div className="space-y-1.5" data-testid="pending-domain-select">
      {showLabel ? (
        <div className="font-medium" style={{ color: token.colorTextSecondary }}>
          所属知识域
        </div>
      ) : null}
      <Select
        mode="multiple"
        className="w-full"
        value={value}
        onChange={onChange}
        disabled={disabled}
        loading={domainsQuery.isPending}
        placeholder="选择所属知识域（选填，不选则归入默认域）"
        options={[...domains.map((d) => ({ value: d.id, label: d.name })), ...fallbackOptions]}
        data-testid="pending-domain-select-input"
      />
      <Typography.Text type="secondary" className="micro">
        按来源文档自动建议，可改选或清空
      </Typography.Text>
    </div>
  );
}
