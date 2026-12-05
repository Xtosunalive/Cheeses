import { ApiClientError, apiClient } from "@/lib/api-client";
import { summarizeRebuild } from "@/lib/scan-summary";
import { toast } from "@/lib/toast";
import { useMutation, useQueryClient } from "@tanstack/react-query";

/**
 * 库重建兜底动作（从 App 组合根拆出保持单文件 ≤400 行）：
 * 仅服务于启动加载失败态（LoadErrorState）的「重建索引」兜底；成功后全局失效缓存并
 * 按摘要级别给轻通知，失败写全局错误横幅（横幅清空传 null）。
 */
export function useLibraryRebuild(onBanner: (message: string | null) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["library", "rebuild"],
    mutationFn: apiClient.rebuildIndex,
    onSuccess: async (res) => {
      onBanner(null);
      const summary = summarizeRebuild(res);
      if (summary.level === "warning") {
        toast.warning(summary.text);
      } else {
        toast.info(summary.text);
      }
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      onBanner(err instanceof ApiClientError ? err.message : "重建索引失败，请重试。");
    },
  });
}
