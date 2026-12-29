import { apiClient } from "@/lib/api-client";
import { useOptionalAuth } from "@/lib/auth-context";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";
import { AuditOperationsCard } from "./AuditOperationsCard";
import { OwnerAuditCards } from "./OwnerAuditCards";

const AUDIT_STALE_TIME_MS = 10_000;

/**
 * 设置 → 运行日志（ADR-056 单职责独立子页；ADR-066 一卡一类 + ADR-067 按通用语义拆卡）。
 */
export function LogsPanel() {
  const auth = useOptionalAuth();
  const isOwner = auth === null || auth.status?.account?.system_role === "owner";

  const securityQuery = useQuery({
    queryKey: queryKeys.securitySettings,
    queryFn: apiClient.getSecuritySettings,
    staleTime: 30_000,
    enabled: isOwner,
  });

  const auditQuery = useQuery({
    queryKey: queryKeys.auditLogs({ category: "all", limit: 50 }),
    queryFn: () => apiClient.getAuditLogs({ category: "all", limit: 50 }),
    staleTime: AUDIT_STALE_TIME_MS,
    enabled: isOwner,
  });

  return (
    <div className="flex flex-col gap-4" data-testid="settings-logs-panel">
      <AuditOperationsCard />
      {isOwner ? <OwnerAuditCards auditQuery={auditQuery} securityQuery={securityQuery} /> : null}
    </div>
  );
}
