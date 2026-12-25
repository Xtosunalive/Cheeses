import { invalidateV38Caches, queryKeys } from "@/lib/query-keys";
import type { SecuritySettingsResponse } from "@cheeses/shared";
import type { QueryClient } from "@tanstack/react-query";

/**
 * 本机安全配置写入成功后的统一回填（隐私保护三卡与个人信息项弹窗共用，ADR-064）：
 * 以响应整体回填 security-settings 缓存，并精准失效随 PII 策略变化的只读视图。
 */
export function patchSecurityAndRefresh(
  queryClient: QueryClient,
  res: SecuritySettingsResponse,
): void {
  queryClient.setQueryData<SecuritySettingsResponse>(queryKeys.securitySettings, res);
  // PII 开启或规则变更会即时刷新文档/概念只读 PII 标记，写后精准失效相关读视图
  void queryClient.invalidateQueries({ queryKey: ["documents-tree"] });
  void queryClient.invalidateQueries({ queryKey: ["document-detail"] });
  void queryClient.invalidateQueries({ queryKey: ["concepts"] });
  void queryClient.invalidateQueries({ queryKey: ["concept-detail"] });
  invalidateV38Caches(queryClient);
}
