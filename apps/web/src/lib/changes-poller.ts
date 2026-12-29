import { apiClient } from "@/lib/api-client";
import { hasDirtySessions } from "@/lib/unsaved-guard";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";

export const CHANGES_POLL_INTERVAL_MS = 1500;

export interface UseChangesPollerOptions {
  /** 轮询间隔（毫秒），默认 1500ms。 */
  intervalMs?: number;
  /** 是否启用轮询，默认 true（若 apiClient.fetchChangesSince 不存在则自动禁用）。 */
  enabled?: boolean;
  /** 自定义脏状态判断函数，默认读取全局 `hasDirtySessions()`。 */
  isDirty?: () => boolean;
}

export interface UseChangesPollerResult {
  hasRemoteChanges: boolean;
  latestCursor: number;
  refreshNow: () => Promise<void>;
  pollOnce: () => Promise<void>;
}

/**
 * v2.0 M17 `GET /api/system/changes-since` 增量游标轮询：
 * - 首次轮询建立基准游标，不弹提示条；
 * - 后续发现新变更时：
 *   - 若当前无未保存脏表单，自动刷新查询缓存；
 *   - 若当前存在脏表单（`isDirty`），绝不静默覆盖用户输入，仅置位 `hasRemoteChanges`，由壳层展示轻量提示条。
 */
export function useChangesPoller(options?: UseChangesPollerOptions): UseChangesPollerResult {
  const intervalMs = options?.intervalMs ?? CHANGES_POLL_INTERVAL_MS;
  const hasEndpoint = typeof apiClient.fetchChangesSince === "function";
  const enabled = (options?.enabled ?? true) && hasEndpoint;
  const isDirtyFn = options?.isDirty ?? hasDirtySessions;

  const queryClient = useQueryClient();
  const cursorRef = useRef<number>(0);
  const initializedRef = useRef<boolean>(false);
  const pollingRef = useRef<boolean>(false);
  const isDirtyRef = useRef(isDirtyFn);
  isDirtyRef.current = isDirtyFn;

  const [hasRemoteChanges, setHasRemoteChanges] = useState(false);
  const [latestCursor, setLatestCursor] = useState(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const pollOnce = useCallback(async () => {
    if (!enabled || pollingRef.current) return;
    pollingRef.current = true;
    try {
      const res = await apiClient.fetchChangesSince(cursorRef.current);
      if (!mountedRef.current) return;
      if (!initializedRef.current) {
        initializedRef.current = true;
        cursorRef.current = res.latest_cursor;
        setLatestCursor(res.latest_cursor);
        return;
      }

      const hasNew = res.changes.length > 0 || res.latest_cursor > cursorRef.current;
      if (res.latest_cursor > cursorRef.current) {
        cursorRef.current = res.latest_cursor;
        setLatestCursor(res.latest_cursor);
      }
      if (!hasNew) return;

      if (isDirtyRef.current()) {
        setHasRemoteChanges(true);
      } else {
        setHasRemoteChanges(false);
        await queryClient.invalidateQueries();
      }
    } catch {
      // 后台轮询静默容错，避免网络抖动弹出干扰 toast
    } finally {
      pollingRef.current = false;
    }
  }, [enabled, queryClient]);

  useEffect(() => {
    if (!enabled) return undefined;
    void pollOnce();
    const timer = window.setInterval(() => {
      void pollOnce();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [enabled, intervalMs, pollOnce]);

  const refreshNow = useCallback(async () => {
    setHasRemoteChanges(false);
    await queryClient.invalidateQueries();
  }, [queryClient]);

  return {
    hasRemoteChanges,
    latestCursor,
    refreshNow,
    pollOnce,
  };
}
