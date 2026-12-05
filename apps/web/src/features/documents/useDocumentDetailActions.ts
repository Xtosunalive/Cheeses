import { toastDiscoveryResult } from "@/lib/ai-discovery";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { DocumentDetailResponse } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

/**
 * 文档详情页动作组 hook（从 DocumentDetailView 拆出保持单组件 ≤400 行）：
 * 更新基线、按需「AI 发现」（绝不随保存自动触发）、忽略待确认候选、v1.3 所属知识域
 * 原地挂载/移出（仅写 `domain.linked_doc_ids`，零安全副作用）——统一就地 actionError
 * 呈现（绝不弹窗）与全局缓存失效。
 * v1.3（AC-R13-06）：云端模型命中 `ai_processing` 范围外时后端返
 * `403 AI_CONSENT_REQUIRED`，本 hook 置 `consentRequired` 供调用侧就地弹单次确认窗；
 * 黑名单（decision=deny）与其他错误码维持既有错误态，绝不弹确认窗。
 */
export function useDocumentDetailActions(
  documentId: string,
  onRejected?: (pendingKey: string) => void,
) {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const [consentRequired, setConsentRequired] = useState(false);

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
    mutationFn: (opts?: { oneTimeConsent?: boolean }) =>
      apiClient.runAiDiscovery({
        scope: "document",
        document_id: documentId,
        ...(opts?.oneTimeConsent ? { one_time_consent: true } : {}),
      }),
    onSuccess: async (result) => {
      setActionError(null);
      setConsentRequired(false);
      toastDiscoveryResult(result);
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      const isConsentError =
        err instanceof ApiClientError && err.status === 403 && err.code === "AI_CONSENT_REQUIRED";
      // 黑名单/已排除文档维持硬拦截提示：deny 裁决绝不进单次确认窗
      const decision =
        queryClient.getQueryData<DocumentDetailResponse>(queryKeys.documentDetail(documentId))
          ?.ai_policy_decision.decision ?? "confirm";
      if (isConsentError && decision !== "deny") {
        setActionError(null);
        setConsentRequired(true);
        return;
      }
      setActionError(err instanceof Error ? err.message : "AI 发现失败，请重试。");
    },
  });

  /**
   * 「允许「<dir>/」目录 / 允许本文」：先读当前策略增量追加 `ai_processing` 白名单
   * （提供的子块整块替换，绝不覆盖 `mcp_exposure`），成功后自动触发发现。
   */
  const allowScopeMutation = useMutation({
    mutationFn: async (dirPrefix: string | null) => {
      const current = await apiClient.getAccessPolicy();
      if (dirPrefix) {
        const existing = current.access_policy.ai_processing.allowed_dir_prefixes;
        if (!existing.includes(dirPrefix)) {
          await apiClient.updateAccessPolicy({
            ai_processing: { allowed_dir_prefixes: [...existing, dirPrefix] },
          });
        }
      } else {
        const existing = current.access_policy.ai_processing.allowed_doc_ids;
        if (!existing.includes(documentId)) {
          await apiClient.updateAccessPolicy({
            ai_processing: { allowed_doc_ids: [...existing, documentId] },
          });
        }
      }
    },
    onSuccess: async () => {
      setConsentRequired(false);
      await queryClient.invalidateQueries({ queryKey: queryKeys.accessPolicy });
      await queryClient.invalidateQueries({ queryKey: ["documents-tree"] });
      await queryClient.invalidateQueries({ queryKey: queryKeys.aiStatus });
      // 白名单就位后自动触发发现（免确认直通）
      discoverMutation.mutate();
    },
    onError: (err) => {
      setConsentRequired(false);
      setActionError(err instanceof ApiClientError ? err.message : "更新允许范围失败，请重试。");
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

  return {
    actionError,
    setActionError,
    acknowledgeMutation,
    discoverMutation,
    allowScopeMutation,
    rejectMutation,
    domainLinkMutation,
    /** true 表示命中范围外单次确认待裁决（调用侧据此弹 `ai-consent-modal`）。 */
    consentRequired,
    dismissConsentRequired: () => setConsentRequired(false),
  };
}
