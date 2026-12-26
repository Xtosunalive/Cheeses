import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { PendingConceptDetailResponse } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { PropertyRow } from "./ConceptFormFields";
import { evidenceKey } from "./evidence-line";

export function buildPrefilledProperties(draftProperties?: Record<string, unknown>): PropertyRow[] {
  return Object.entries(draftProperties ?? {}).map(([key, value], idx) => ({
    id: `pending-prop-${idx}-${key}`,
    key,
    value: String(value),
  }));
}

export function buildSelectedEvidence(
  evidence: PendingConceptDetailResponse["evidence"],
  removedKeys: readonly string[],
) {
  if (removedKeys.length === 0) return undefined;
  const removedSet = new Set(removedKeys);
  return evidence
    .filter((ev) => !removedSet.has(evidenceKey(ev)))
    .map(({ document_id, relative_path, content_hash, locator, excerpt }) => ({
      document_id,
      relative_path,
      content_hash,
      locator,
      excerpt,
    }));
}

export function usePendingConfirmMutations(
  activeSessionKey: string,
  pendingKey: string,
  onConfirmed: (conceptId: string) => void,
  onRejected: () => void,
  setErrorMsg: (msg: string | null) => void,
) {
  const queryClient = useQueryClient();
  const [isSettled, setIsSettled] = useState(false);
  const settledRef = useRef(false);

  useEffect(() => {
    void activeSessionKey;
    settledRef.current = false;
    setIsSettled(false);
    return () => {
      // 仅在组件卸载（0 个活跃 observer）后清理已办结候选的缓存，避免卸载前 removeQueries 触发重拉 404
      if (settledRef.current) {
        queryClient.removeQueries({ queryKey: queryKeys.pendingConceptDetail(pendingKey) });
      }
    };
  }, [activeSessionKey, pendingKey, queryClient]);

  const finishAndInvalidate = async (afterCancel: () => void) => {
    settledRef.current = true;
    setIsSettled(true);
    const selfKey = queryKeys.pendingConceptDetail(pendingKey);
    await queryClient.cancelQueries({ queryKey: selfKey });
    afterCancel();
    await queryClient.invalidateQueries({
      predicate: (query) => query.queryKey[0] !== selfKey[0],
    });
  };

  const confirmMutation = useMutation({
    mutationFn: apiClient.confirmConcept,
    onSuccess: async (res) => {
      await finishAndInvalidate(() => {
        toast.success("概念已确认并落盘");
        onConfirmed(res.concept.id);
      });
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : "确认并落盘失败，请重试。");
    },
  });
  const rejectMutation = useMutation({
    mutationFn: apiClient.rejectConcept,
    onSuccess: async () => {
      await finishAndInvalidate(() => {
        toast.info("已忽略该待确认概念");
        onRejected();
      });
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : "忽略失败，请重试。");
    },
  });
  return { confirmMutation, rejectMutation, isSettled };
}
