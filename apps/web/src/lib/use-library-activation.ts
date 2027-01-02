import { apiClient, bumpLibraryGeneration, setExpectedLibraryId } from "@/lib/api-client";
import { useOptionalAuth } from "@/lib/auth-context";
import { queryKeys } from "@/lib/query-keys";
import { clearRecentDocs } from "@/lib/recent-docs";
import { toast } from "@/lib/toast";
import type { LibraryEntry, RegisterLibraryRequest } from "@cheeses/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";

export interface UseLibraryActivationOptions {
  readonly onActivated?: (entry: LibraryEntry) => void;
}

export interface UseLibraryActivationResult {
  readonly switchingId: string | null;
  readonly registering: boolean;
  readonly mountingDemo: boolean;
  readonly isBusy: boolean;
  readonly switchLibrary: (id: string) => Promise<LibraryEntry | null>;
  readonly registerAndActivate: (
    input: Omit<RegisterLibraryRequest, "activate">,
    options?: { readonly silentErrorToast?: boolean },
  ) => Promise<LibraryEntry | null>;
  readonly mountDemoLibrary: (options?: {
    readonly silentErrorToast?: boolean;
  }) => Promise<LibraryEntry | null>;
}

/** 统一知识库激活链路（切库 / 登记并打开 / 载入示例笔记）：保障代际计数、缓存清理与最近阅读隔离。 */
export function useLibraryActivation(
  options?: UseLibraryActivationOptions,
): UseLibraryActivationResult {
  const queryClient = useQueryClient();
  const auth = useOptionalAuth();
  const onActivatedRef = useRef(options?.onActivated);
  onActivatedRef.current = options?.onActivated;

  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [registering, setRegistering] = useState(false);
  const [mountingDemo, setMountingDemo] = useState(false);

  const finalizeActivation = useCallback(
    async (activeId: string, library: LibraryEntry, successMessage: string) => {
      setExpectedLibraryId(activeId);
      bumpLibraryGeneration();
      clearRecentDocs();
      await queryClient.cancelQueries();
      queryClient.clear();
      await auth?.refetchStatus();
      onActivatedRef.current?.(library);
      toast.success(successMessage);
    },
    [auth, queryClient],
  );

  const switchLibrary = useCallback(
    async (id: string): Promise<LibraryEntry | null> => {
      setSwitchingId(id);
      try {
        const res = await apiClient.switchLibrary(id);
        await finalizeActivation(
          res.active_library_id,
          res.library,
          `已切换至知识库「${res.library.display_name}」`,
        );
        return res.library;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "切换知识库失败，请重试。");
        return null;
      } finally {
        setSwitchingId(null);
      }
    },
    [finalizeActivation],
  );

  const registerAndActivate = useCallback(
    async (
      input: Omit<RegisterLibraryRequest, "activate">,
      callOptions?: { readonly silentErrorToast?: boolean },
    ): Promise<LibraryEntry | null> => {
      setRegistering(true);
      try {
        const res = await apiClient.registerLibrary({ ...input, activate: true });
        const activeId = res.active_library_id ?? res.library.id;
        await finalizeActivation(
          activeId,
          res.library,
          `已打开并切换至知识库「${res.library.display_name}」`,
        );
        return res.library;
      } catch (err) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.libraries });
        if (callOptions?.silentErrorToast) {
          throw err;
        }
        toast.error(err instanceof Error ? err.message : "登记知识库失败，请检查路径后重试。");
        return null;
      } finally {
        setRegistering(false);
      }
    },
    [finalizeActivation, queryClient],
  );

  const mountDemoLibrary = useCallback(
    async (callOptions?: {
      readonly silentErrorToast?: boolean;
    }): Promise<LibraryEntry | null> => {
      setMountingDemo(true);
      try {
        const res = await apiClient.mountDemoLibrary();
        await finalizeActivation(res.active_library_id, res.library, "已载入示例笔记");
        return res.library;
      } catch (err) {
        if (callOptions?.silentErrorToast) {
          throw err;
        }
        toast.error(err instanceof Error ? err.message : "载入示例笔记失败，请重试。");
        return null;
      } finally {
        setMountingDemo(false);
      }
    },
    [finalizeActivation],
  );

  return {
    switchingId,
    registering,
    mountingDemo,
    isBusy: switchingId !== null || registering || mountingDemo,
    switchLibrary,
    registerAndActivate,
    mountDemoLibrary,
  };
}
