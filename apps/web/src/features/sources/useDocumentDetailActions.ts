import { ApiClientError, apiClient } from "@/lib/api-client";
import { toast } from "@/lib/toast";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

/**
 * 文档详情页动作组 hook（从 DocumentDetailView 拆出保持单组件 ≤400 行）：
 * 更新基线、忽略待确认候选、所属知识域原地挂载/移出、划词暂存待确认概念。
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

  /** 原地挂载/移出当前文档（仅写对应域 `linked_doc_ids`，绝不改任何访问策略）。 */
  const domainLinkMutation = useMutation({
    mutationFn: ({ domainId, linkedDocIds }: { domainId: string; linkedDocIds: string[] }) =>
      apiClient.updateDomain(domainId, { linked_doc_ids: linkedDocIds }),
    onSuccess: async () => {
      setActionError(null);
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : "更新知识域挂载失败，请重试。");
    },
  });

  /** v1.4（ADR-086）：划词 1 击暂存 / 速收模式（仅写 SQLite，绝不改原文或落盘 concepts/*.md）。 */
  const stashPendingMutation = useMutation({
    mutationFn: (payload: {
      readonly name: string;
      readonly relativePath: string;
      readonly contentHash: string;
      readonly lineNo: number;
      readonly excerpt: string;
    }) =>
      apiClient.stashPendingConcept({
        name: payload.name,
        evidence: {
          document_id: documentId,
          relative_path: payload.relativePath,
          content_hash: payload.contentHash,
          locator: `L${payload.lineNo}`,
          excerpt: payload.excerpt,
        },
      }),
    onSuccess: async (res, vars) => {
      setActionError(null);
      if (res.status === "created") {
        toast.success(`已暂存待确认概念「${vars.name}」`);
      } else if (res.status === "appended") {
        toast.success(`已为「${vars.name}」追加此行出处`);
      } else {
        toast.info(`「${vars.name}」已有同名已确认概念，请通过划词工具条选择关联或另建`);
      }
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "暂存待确认概念失败，请重试。");
    },
  });

  return {
    actionError,
    setActionError,
    acknowledgeMutation,
    rejectMutation,
    domainLinkMutation,
    stashPendingMutation,
  };
}
