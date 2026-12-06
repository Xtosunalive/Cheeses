import {
  isCachedSlotDisabled,
  isModelNotConfiguredError,
  notifyModelNotConfigured,
  toastDiscoveryResult,
} from "@/lib/ai-discovery";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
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
      if (isModelNotConfiguredError(err)) {
        setActionError(null);
        notifyModelNotConfigured("discovery");
        return;
      }
      setActionError(err instanceof Error ? err.message : "AI 发现失败，请重试。");
    },
  });

  /** 触发单篇发现（ADR-083 1B：按钮不置灰，若缓存已明确发现模型未配置则直出引导提示）。 */
  const triggerDiscover = (opts?: { oneTimeConsent?: boolean }) => {
    if (isCachedSlotDisabled(queryClient, "discovery")) {
      setActionError(null);
      notifyModelNotConfigured("discovery");
      return;
    }
    discoverMutation.mutate(opts);
  };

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
    discoverMutation,
    triggerDiscover,
    rejectMutation,
    domainLinkMutation,
    stashPendingMutation,
    /** true 表示命中范围外单次确认待裁决（调用侧据此弹 `ai-consent-modal`）。 */
    consentRequired,
    dismissConsentRequired: () => setConsentRequired(false),
  };
}
