import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { useAuthorDisplay } from "@/lib/author-display";
import { formatLocalTime } from "@/lib/format-time";
import { queryKeys } from "@/lib/query-keys";
import type { AuditEntriesResponse, AuditOperationEntry } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Badge, Card, List, Space, Spin, Tag, Typography, theme } from "antd";

const OPERATION_LABELS: Record<string, string> = {
  "concept.create": "创建概念",
  "concept.update": "更新概念",
  "concept.delete": "删除概念",
  "relation.create": "创建关系",
  "relation.update": "更新关系",
  "relation.delete": "删除关系",
  "proposal.created": "提交变更申请",
  "proposal.approved": "批准变更申请",
  "proposal.rejected": "驳回变更申请",
  "proposal.withdrawn": "撤回变更申请",
  "governance.proposal_create": "提交变更申请",
  "governance.proposal_approve": "批准变更申请",
  "governance.proposal_reject": "驳回变更申请",
  "governance.proposal_withdraw": "撤回变更申请",
  "alias_glossary.create": "新增别名词典",
  "alias_glossary.update": "更新别名词典",
  "alias_glossary.delete": "删除别名词典",
  "auth.bootstrap_owner": "初始化所有者",
  "backup.export": "导出备份",
  "backup.restore": "执行恢复",
  "document.owner_read_private": "读取私有文档",
  "mcp.token_create": "创建 MCP 令牌",
  "mcp.token_revoke": "吊销 MCP 令牌",
  "mcp.token_rotate": "轮换 MCP 令牌",
  "org.account.create": "新增成员账号",
  "org.account.update": "更新成员账号",
  "org.sync": "同步组织目录",
  "relation.auto_clean": "清理失效关系",
};

const AUDIT_SCOPE_LABELS: Record<AuditEntriesResponse["scope"], string> = {
  owner_all: "全部正式写操作",
  steward_domains: "我维护的知识域",
  actor_only: "本人操作",
};

const RISK_TIER_LABELS: Record<AuditOperationEntry["risk_tier"], string> = {
  L1: "低风险",
  L2: "中风险",
  L3: "高风险",
};

function formatOperationLabel(actionId: string): string {
  return OPERATION_LABELS[actionId] ?? "系统操作";
}

function AuditOperationRow({ item }: { item: AuditOperationEntry }) {
  const { displayAuthor } = useAuthorDisplay();
  return (
    <List.Item className="px-0! py-1.5!" data-testid="audit-operation-item">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <Space size={6} className="min-w-0">
            <Badge
              status={item.outcome === "ok" || item.outcome === "success" ? "success" : "warning"}
              aria-hidden="true"
            />
            <Tag style={{ marginInlineEnd: 0 }}>{RISK_TIER_LABELS[item.risk_tier]}</Tag>
            <Typography.Text className="min-w-0 truncate">
              {formatOperationLabel(item.action_id)}
            </Typography.Text>
          </Space>
          <Typography.Text type="secondary" className="tabular-nums">
            {formatLocalTime(item.created_at)}
          </Typography.Text>
        </div>
        <Typography.Paragraph
          className="mb-0!"
          type="secondary"
          ellipsis={{ tooltip: { title: item.detail_summary } }}
        >
          {displayAuthor(item.actor_user_id)} · {item.detail_summary || "无附加说明"}
        </Typography.Paragraph>
      </div>
    </List.Item>
  );
}

export function AuditOperationsCard() {
  const { token } = theme.useToken();
  const operationQuery = useQuery({
    queryKey: queryKeys.auditEntries(),
    queryFn: () => apiClient.getAuditEntries({ limit: 50 }),
    staleTime: 10_000,
  });

  return (
    <Card
      size="small"
      title="操作记录"
      extra={
        <Typography.Text type="secondary">
          {AUDIT_SCOPE_LABELS[operationQuery.data?.scope ?? "actor_only"]}
        </Typography.Text>
      }
      data-testid="audit-operations-card"
    >
      {operationQuery.isLoading ? (
        <div className="flex justify-center py-6">
          <Spin />
        </div>
      ) : operationQuery.isError ? (
        <QueryErrorState
          error={operationQuery.error}
          onRetry={() => void operationQuery.refetch()}
          compact
        />
      ) : (operationQuery.data?.items.length ?? 0) === 0 ? (
        <div
          className="rounded-[6px] px-3 py-5 text-center"
          style={{ background: token.colorFillQuaternary, color: token.colorTextTertiary }}
          data-testid="audit-operations-empty"
        >
          暂无可见操作记录
        </div>
      ) : (
        <div className="max-h-[320px] overflow-y-auto" data-testid="audit-operations-list">
          <List
            size="small"
            split
            dataSource={operationQuery.data?.items ?? []}
            rowKey={(item) => item.seq}
            renderItem={(item) => <AuditOperationRow item={item} />}
          />
        </div>
      )}
    </Card>
  );
}
