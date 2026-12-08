import { ApiClientError } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { AiStatusResponse, DiscoveryRunResponse } from "@cheeses/shared";
import type { QueryClient } from "@tanstack/react-query";
import { Button } from "antd";

/**
 * 发现完成的统一反馈文案（M9 契约 07：设置页 / 单篇文档页 / 收件箱共用，
 * 保持逐字一致，pii_skipped_count > 0 时追加跳过敏感文档数）。
 * v2.0 M18（ADR-093 / 契约 07 §4.2「AI 输出健壮化扩展」）：
 * - `status="failed"` → 改弹错误提示（绝不伪装完成）；
 * - `incomplete_batches ?? 0` 非零（补齐 + 截断作废批次）→ 整体降级为警告提示并明示
 *   「N 个批次未完成（补齐/截断作废）」，可观测不静默；缺省语义为 0（完全健康运行）。
 */
export function toastDiscoveryResult(result: DiscoveryRunResponse): void {
  if (result.status === "failed") {
    toast.error("发现失败：本次运行未产出有效候选，请检查模型服务后重试。");
    return;
  }
  const skippedSuffix =
    result.pii_skipped_count > 0 ? `、跳过敏感文档 ${result.pii_skipped_count} 篇` : "";
  const summary = `发现完成：新增待确认概念 ${result.pending_concepts_added} 条、归并建议 ${result.clusters_added} 组、候选关系 ${result.pending_relations_added} 条${skippedSuffix}`;
  const incompleteBatches = result.incomplete_batches ?? 0;
  if (incompleteBatches > 0) {
    toast.warning(
      `${summary}；另有 ${incompleteBatches} 个批次未完成（补齐/截断作废），相关文档可重新运行发现。`,
    );
    return;
  }
  toast.success(summary);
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
