import { ApiClientError } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { AiStatusResponse, DiscoveryRunResponse } from "@cheeses/shared";
import type { QueryClient } from "@tanstack/react-query";
import { Button } from "antd";

/**
 * 发现完成的统一反馈文案（M9 契约 07：设置页 / 单篇文档页 / 收件箱共用，
 * 保持逐字一致，pii_skipped_count > 0 时追加跳过敏感文档数）。
 */
export function toastDiscoveryResult(result: DiscoveryRunResponse): void {
  const skippedSuffix =
    result.pii_skipped_count > 0 ? `、跳过敏感文档 ${result.pii_skipped_count} 篇` : "";
  toast.success(
    `发现完成：新增待确认概念 ${result.pending_concepts_added} 条、归并建议 ${result.clusters_added} 组、候选关系 ${result.pending_relations_added} 条${skippedSuffix}`,
  );
}

/** 业务视图 AI 入口模型未配置统一 1B 提示（ADR-083）：不置灰按钮，点击后弹出带直达链接轻提示。 */
export function notifyModelNotConfigured(task: "discovery" | "wiki"): void {
  const label = task === "discovery" ? "发现模型" : "综述起草模型";
  toast.warning(
    <span
      className="inline-flex flex-wrap items-center gap-1"
      data-testid="toast-model-unconfigured"
    >
      <span>尚未配置{label}</span>
      <Button
        type="link"
        size="small"
        className="h-auto! px-1! py-0!"
        href="#/settings/models"
        data-testid="toast-goto-models"
      >
        去配置模型
      </Button>
    </span>,
  );
}

/** 读取缓存 `aiStatus` 判定对应模型槽位是否已明确处于未配置态（未加载时返回 false，交后端 422 兜底）。 */
export function isCachedSlotDisabled(
  queryClient: QueryClient,
  task: "discovery" | "wiki",
): boolean {
  const status = queryClient.getQueryData<AiStatusResponse>(queryKeys.aiStatus);
  if (!status) return false;
  const slot = status.models.find((item) => item.task === task);
  return slot !== undefined && !slot.enabled;
}

/** 识别服务端返回的「发现/综述模型未配置」422 兜底响应，统一转 1B 引导提示。 */
export function isModelNotConfiguredError(err: unknown): boolean {
  if (!(err instanceof ApiClientError) || err.status !== 422) {
    return false;
  }
  const hasModelField = (err.details ?? []).some(
    (d) => d.field === "CHEESES_AI_DISCOVERY_BASE_URL" || d.field === "CHEESES_AI_WIKI_BASE_URL",
  );
  return (
    hasModelField ||
    err.message.includes("尚未配置发现模型") ||
    err.message.includes("尚未配置综述起草模型")
  );
}
