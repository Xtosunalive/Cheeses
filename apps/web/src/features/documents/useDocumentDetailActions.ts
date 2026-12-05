import { toastDiscoveryResult } from "@/lib/ai-discovery";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

/**
 * 文档详情页动作组 hook（从 DocumentDetailView 拆出保持单组件 ≤400 行）：
 * 更新基线、按需「AI 发现」（绝不随保存自动触发）、忽略待确认候选——统一就地
 * actionError 呈现（绝不弹窗）与全局缓存失效。
 */
export function useDocumentDetailActions(
  documentId: string,
  onRejected?: (pendingKey: string) => void,
) {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);

  const acknowledgeMutation = useMutation({
    mutationFn: () => apiClient.acknowledgeDocument(documentId),
    onSuccess: async () => {
      setActionError(null);
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : "更新基线失败，请重试。");
    },
  });

  const discoverMutation = useMutation({
    mutationFn: () => apiClient.runAiDiscovery({ scope: "document", document_id: documentId }),
    onSuccess: async (result) => {
      setActionError(null);
      toastDiscoveryResult(result);
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      // ADR-066：发现范围依赖知识域授权，403 时把「去哪配置」直接说清楚
      const base = err instanceof Error ? err.message : "AI 发现失败，请重试。";
      const guided =
        err instanceof ApiClientError && err.status === 403
          ? `${base}。可先到「设置 → 知识域」为该文档所属知识域开启「允许 AI / MCP 访问」。`
          : base;
      setActionError(guided);
    },
  });

  const rejectMutation = useMutation({
    mutationFn: (pendingKey: string) => apiClient.rejectConcept({ pending_key: pendingKey }),
    onSuccess: async (_data, rejectedPendingKey) => {
      setActionError(null);
      onRejected?.(rejectedPendingKey);
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : "忽略失败，请重试。");
    },
  });

  return {
    actionError,
    setActionError,
    acknowledgeMutation,
    discoverMutation,
    rejectMutation,
  };
}
