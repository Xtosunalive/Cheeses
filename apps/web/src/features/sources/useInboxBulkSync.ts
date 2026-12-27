import { ApiClientError, apiClient } from "@/lib/api-client";
import { getExpectedLibraryId, getLibraryGeneration } from "@/lib/api-client-core";
import { queryKeys } from "@/lib/query-keys";
import type { DocumentListItem } from "@cheeses/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

export interface BulkSyncFailure {
  readonly document: DocumentListItem;
  readonly reason: string;
}

export interface BulkSyncResult {
  readonly synced: readonly DocumentListItem[];
  readonly failed: readonly BulkSyncFailure[];
  /** 本轮在跑完前被取消：已完成的篇数保留，未处理的不再续发。 */
  readonly cancelled: boolean;
}

export interface BulkSyncSnapshot {
  readonly phase: "idle" | "running" | "done";
  readonly done: number;
  readonly total: number;
  readonly result: BulkSyncResult | null;
  /** 本轮是否只重试失败项（单行「重试」或「重试失败项」）。 */
  readonly retrying: boolean;
}

/** UI-R5-04：权限失败 / 版本冲突按签收文案就近提示，其余沿用服务端统一中文映射消息。 */
function describeAcknowledgeFailure(err: unknown): string {
  if (err instanceof ApiClientError) {
    if (err.status === 403) return "无法同步，请检查权限";
    if (err.status === 409) return "内容已变更，请刷新后重试";
    return err.message;
  }
  return "同步失败，请重试。";
}

const EMPTY_RESULT: BulkSyncResult = { synced: [], failed: [], cancelled: false };
const IDLE_SNAPSHOT: BulkSyncSnapshot = {
  phase: "idle",
  done: 0,
  total: 0,
  result: null,
  retrying: false,
};

interface LibrarySession {
  readonly generation: number;
  readonly libraryId: string | null;
}

function captureLibrarySession(): LibrarySession {
  return { generation: getLibraryGeneration(), libraryId: getExpectedLibraryId() };
}

function isSessionCurrent(session: LibrarySession): boolean {
  return (
    getLibraryGeneration() === session.generation && getExpectedLibraryId() === session.libraryId
  );
}

/** 把一轮重试结果并回上一轮结果：成功项从未失败移到已同步，仍失败项保留原因。 */
function mergeRetryIntoResult(previous: BulkSyncResult, retry: BulkSyncResult) {
  const resolvedIds = new Set(retry.synced.map((doc) => doc.id));
  const failedIds = new Set(retry.failed.map((item) => item.document.id));
  const keptFailures = previous.failed.filter(
    (item) => !resolvedIds.has(item.document.id) && !failedIds.has(item.document.id),
  );
  return {
    synced: [...previous.synced, ...retry.synced],
    failed: [...keptFailures, ...retry.failed],
    cancelled: previous.cancelled || retry.cancelled,
  };
}

/**
 * 收件箱「全部同步」状态机（v3.14 UI-R5-02/03/04）：
 * - 清单来自 `GET /api/documents/tree?drifted_only=true`（不带目录过滤），按当前读者可见性投影；
 * - 逐篇串行调用既有单篇同步接口，每步前检查取消与知识库代际，切库 / 换账号即停止续发并丢弃旧结果；
 * - 「重试失败项」只对失败篇续发并并回原结果，不清除概念引用警告。
 */
export function useInboxBulkSync() {
  const queryClient = useQueryClient();
  const [snapshot, setSnapshot] = useState<BulkSyncSnapshot>(IDLE_SNAPSHOT);
  const cancelRef = useRef<() => void>(() => {});

  useEffect(() => () => cancelRef.current(), []);

  const stopIfStale = useCallback((session: LibrarySession) => {
    if (isSessionCurrent(session)) return false;
    cancelRef.current();
    setSnapshot(IDLE_SNAPSHOT);
    return true;
  }, []);

  const execute = useCallback(
    async (
      targets: readonly DocumentListItem[],
      options: { retrying: boolean; base: BulkSyncResult },
    ) => {
      if (targets.length === 0) return;
      const session = captureLibrarySession();
      let cancelled = false;
      cancelRef.current = () => {
        cancelled = true;
      };

      const synced: DocumentListItem[] = [];
      const failed: BulkSyncFailure[] = [];
      setSnapshot({
        phase: "running",
        done: 0,
        total: targets.length,
        result: options.base,
        retrying: options.retrying,
      });

      for (const doc of targets) {
        if (stopIfStale(session)) return;
        if (cancelled) break;
        try {
          await apiClient.acknowledgeDocument(doc.id);
          synced.push(doc);
        } catch (err) {
          failed.push({ document: doc, reason: describeAcknowledgeFailure(err) });
        }
        if (stopIfStale(session)) return;
        if (cancelled) break;
        setSnapshot((prev) => ({ ...prev, done: prev.done + 1 }));
      }

      // 同步只刷新文档基线：失效文档树 / 详情 / 概念列表与详情，真变化重新评估后仍可见。
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["documents-tree"] }),
        queryClient.invalidateQueries({ queryKey: ["document-detail"] }),
        queryClient.invalidateQueries({ queryKey: ["concepts"] }),
        queryClient.invalidateQueries({ queryKey: ["concept-detail"] }),
      ]);
      if (stopIfStale(session)) return;

      const settled: BulkSyncResult = { synced, failed, cancelled };
      const merged = options.retrying ? mergeRetryIntoResult(options.base, settled) : settled;
      setSnapshot({
        phase: "done",
        done: merged.synced.length + merged.failed.length,
        total: merged.synced.length + merged.failed.length,
        result: merged,
        retrying: false,
      });
    },
    [queryClient, stopIfStale],
  );

  const runAll = useCallback(
    (targets: readonly DocumentListItem[]) =>
      execute(targets, { retrying: false, base: EMPTY_RESULT }),
    [execute],
  );

  const retryFailures = useCallback(
    (targets: readonly DocumentListItem[]) =>
      execute(targets, { retrying: true, base: snapshot.result ?? EMPTY_RESULT }),
    [execute, snapshot.result],
  );

  const cancel = useCallback(() => {
    cancelRef.current();
  }, []);

  const reset = useCallback(() => {
    cancelRef.current();
    setSnapshot(IDLE_SNAPSHOT);
  }, []);

  return {
    snapshot,
    runAll,
    retryFailures,
    cancel,
    reset,
    /** 当前库完整可见待同步清单（`drifted_only=true`，不带 `dir_path`）。 */
    driftedListQuery: {
      queryKey: queryKeys.documentsTree({ drifted_only: true }),
      queryFn: () => apiClient.getDocumentsTree({ drifted_only: true }),
    },
  };
}

/**
 * 当前概念库中真实待核对的引用数（改写 / 重复 / 删除）。全部同步只刷新文档基线，
 * 这个数字来自概念鲜度投影，与同步操作互不影响，仅用于结果区对照。
 */
export function usePendingReviewCount(): number {
  const conceptsQuery = useQuery({
    queryKey: queryKeys.concepts({}),
    queryFn: () => apiClient.listConcepts({}),
  });
  return (conceptsQuery.data?.items ?? []).filter(
    (card) => card.freshness === "source_changed" || card.freshness === "source_deleted",
  ).length;
}
