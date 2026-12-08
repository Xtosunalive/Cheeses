import {
  isCachedSlotDisabled,
  isModelNotConfiguredError,
  notifyModelNotConfigured,
} from "@/lib/ai-discovery";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { DiscoveryJob } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

/**
 * v3.0 M22 方案 1B：「数据源」统一批量「AI 发现」异步作业 hook：
 * - 平时安静（不主动常驻轮询）；仅当作业处于 `running` 时以 1.5s 轮询已提交进度；
 * - 终态收敛时出 1 条极简 Toast 并失效查询刷新目录树红点 / 待处理队列 / 概念库；
 * - 遇 409 `DISCOVERY_JOB_ACTIVE` 自动接入既有运行中作业，零报错惊扰。
 */

const POLL_INTERVAL_MS = 1500;

function toastBatchJobTerminal(job: DiscoveryJob): void {
  if (job.failed_docs > 0) {
    toast.warning(
      `${job.failed_docs} 篇笔记 AI 发现失败，可在数据源原地重试或前往「设置 → 运行日志」查看详情`,
    );
    return;
  }
  if (job.total_docs === 0) {
    toast.info("范围内笔记均为最新，无需重复扫描");
    return;
  }
  const parts: string[] = [];
  if (job.pending_concepts_added > 0) {
    parts.push(`新增待确认概念 ${job.pending_concepts_added} 条`);
  }
  if (job.clusters_added > 0) {
    parts.push(`归并建议 ${job.clusters_added} 组`);
  }
  if (job.pending_relations_added > 0) {
    parts.push(`候选关系 ${job.pending_relations_added} 条`);
  }
  toast.success(parts.length > 0 ? `AI 发现完成：${parts.join("，")}` : "AI 发现完成");
}

export function useBatchDiscoveryJob() {
  const queryClient = useQueryClient();
  const seenRunningJobIdRef = useRef<string | null>(null);

  const jobQuery = useQuery({
    queryKey: queryKeys.discoveryJobLatest,
    queryFn: () => apiClient.getLatestDiscoveryJob(),
    refetchInterval: (query) =>
      query.state.data?.job?.status === "running" ? POLL_INTERVAL_MS : false,
  });

  const job = jobQuery.data?.job ?? null;
  const isRunning = job?.status === "running";

  useEffect(() => {
    if (!job) return;
    if (job.status === "running") {
      seenRunningJobIdRef.current = job.job_id;
      return;
    }
    if (seenRunningJobIdRef.current === job.job_id) {
      seenRunningJobIdRef.current = null;
      toastBatchJobTerminal(job);
      void queryClient.invalidateQueries();
    }
  }, [job, queryClient]);

  const startMutation = useMutation({
    mutationFn: () => apiClient.startDiscoveryJob({ scope: "incremental_authorized" }),
    onSuccess: (res) => {
      if (res.job.status === "running") {
        seenRunningJobIdRef.current = res.job.job_id;
      } else {
        toastBatchJobTerminal(res.job);
        void queryClient.invalidateQueries();
      }
      queryClient.setQueryData(queryKeys.discoveryJobLatest, { job: res.job });
    },
    onError: (err) => {
      if (
        err instanceof ApiClientError &&
        (err.status === 409 || err.code === "DISCOVERY_JOB_ACTIVE")
      ) {
        toast.info("已有 AI 发现任务正在运行");
        void queryClient.invalidateQueries({ queryKey: queryKeys.discoveryJobLatest });
        return;
      }
      if (isModelNotConfiguredError(err)) {
        notifyModelNotConfigured("discovery");
        return;
      }
      toast.error(err instanceof Error ? err.message : "启动 AI 发现失败，请重试。");
    },
  });

  const startBatchDiscovery = () => {
    if (isCachedSlotDisabled(queryClient, "discovery")) {
      notifyModelNotConfigured("discovery");
      return;
    }
    startMutation.mutate();
  };

  const buttonLabel = isRunning
    ? job.total_docs > 0
      ? `发现中 ${job.committed_docs}/${job.total_docs}`
      : "发现中"
    : "AI 发现";

  return {
    activeJob: job,
    isRunning: isRunning || startMutation.isPending,
    buttonLabel,
    startBatchDiscovery,
  };
}
