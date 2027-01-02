import { getLibraryGeneration } from "@/lib/api-client-core";
import { useOptionalAuth } from "@/lib/auth-context";
import type { AppRoute } from "@/lib/router";
import { useCallback, useEffect, useRef, useState } from "react";
import type { McpOpenPassageTarget } from "./McpPreviewQueryCard";
import {
  type McpReturnScope,
  type McpReturnSnapshot,
  canRestoreMcpReturnSnapshot,
  consumeMcpReturnSnapshot,
  createMcpReturnSnapshot,
} from "./mcp-return-state-pure";

export interface UseMcpReturnFlowParams {
  readonly route: AppRoute;
  readonly libraryId: string | null;
  readonly libraryGeneration: number;
  readonly guardRoute: <R>(navigate: (route: R) => void, route: R) => void;
  readonly rawNavigate: (next: AppRoute) => void;
}

export interface McpReturnFlow {
  readonly pendingReturn: McpReturnSnapshot | null;
  readonly canReturnToMcp: boolean;
  readonly openPassageDocument: (target: McpOpenPassageTarget) => void;
  readonly returnToMcp: () => void;
  readonly clearPendingReturn: () => void;
  readonly reset: () => void;
}

const SETTINGS_SCROLL_SELECTOR = '[data-testid="settings-content-scroll"]';
function isSameScope(a: McpReturnScope, b: McpReturnScope): boolean {
  return (
    a.accountId === b.accountId &&
    a.libraryId === b.libraryId &&
    a.libraryGeneration === b.libraryGeneration
  );
}
function readSettingsScrollTop(): number {
  if (typeof document === "undefined") return 0;
  return document.querySelector(SETTINGS_SCROLL_SELECTOR)?.scrollTop ?? 0;
}
/** MCP 检索测试 → 文档阅读 → 返回检索测试的内存往返状态钩子。 */
export function useMcpReturnFlow({
  route,
  libraryId,
  libraryGeneration,
  guardRoute,
  rawNavigate,
}: UseMcpReturnFlowParams): McpReturnFlow {
  const accountId = useOptionalAuth()?.status?.account?.account_id ?? null;
  const effectiveGeneration = libraryGeneration + getLibraryGeneration();
  const currentScope: McpReturnScope = {
    accountId,
    libraryId,
    libraryGeneration: effectiveGeneration,
  };
  const [activeSnapshot, setActiveSnapshot] = useState<McpReturnSnapshot | null>(null);
  const [pendingReturn, setPendingReturn] = useState<McpReturnSnapshot | null>(null);
  const hasEnteredTargetRef = useRef(false);
  const prevScopeRef = useRef<McpReturnScope>(currentScope);

  useEffect(() => {
    const scope: McpReturnScope = { accountId, libraryId, libraryGeneration: effectiveGeneration };
    const scopeChanged = !isSameScope(prevScopeRef.current, scope);
    prevScopeRef.current = scope;
    if (scopeChanged) {
      hasEnteredTargetRef.current = false;
      setActiveSnapshot(null);
      setPendingReturn(null);
      return;
    }
    const isTargetDoc =
      route.view === "source-detail" &&
      activeSnapshot !== null &&
      route.documentId === activeSnapshot.documentId;
    if (isTargetDoc) {
      hasEnteredTargetRef.current = true;
      return;
    }
    if (route.view === "settings" && route.panel === "mcp") {
      if (activeSnapshot !== null && hasEnteredTargetRef.current) {
        hasEnteredTargetRef.current = false;
        const { restorable } = consumeMcpReturnSnapshot(activeSnapshot, scope);
        setActiveSnapshot(null);
        if (restorable !== null) setPendingReturn(restorable);
      }
      return;
    }
    hasEnteredTargetRef.current = false;
    if (activeSnapshot !== null) setActiveSnapshot(null);
    if (pendingReturn !== null) setPendingReturn(null);
  }, [route, accountId, libraryId, effectiveGeneration, activeSnapshot, pendingReturn]);

  const openPassageDocument = useCallback(
    (target: McpOpenPassageTarget) => {
      const scrollTop = readSettingsScrollTop();
      guardRoute(() => {
        const snapshot = createMcpReturnSnapshot({
          accountId,
          libraryId,
          libraryGeneration: effectiveGeneration,
          ...(target.mode ? { mode: target.mode } : {}),
          queryInput: target.queryInput,
          submittedQuery: target.submittedQuery,
          detailLevel: target.detailLevel,
          targetPassageId: target.passageId,
          documentId: target.documentId,
          startLine: target.startLine,
          scrollTop,
        });
        hasEnteredTargetRef.current = false;
        setActiveSnapshot(snapshot);
        setPendingReturn(null);
        rawNavigate({
          view: "source-detail",
          documentId: target.documentId,
          line: target.startLine,
        });
      }, undefined);
    },
    [accountId, libraryId, effectiveGeneration, guardRoute, rawNavigate],
  );

  const returnToMcp = useCallback(
    () => guardRoute(rawNavigate, { view: "settings", panel: "mcp" }),
    [guardRoute, rawNavigate],
  );
  const clearPendingReturn = useCallback(() => setPendingReturn(null), []);
  const reset = useCallback(() => {
    hasEnteredTargetRef.current = false;
    setActiveSnapshot(null);
    setPendingReturn(null);
  }, []);

  const canReturnToMcp =
    route.view === "source-detail" &&
    activeSnapshot !== null &&
    route.documentId === activeSnapshot.documentId &&
    canRestoreMcpReturnSnapshot(activeSnapshot, currentScope);
  return {
    pendingReturn,
    canReturnToMcp,
    openPassageDocument,
    returnToMcp,
    clearPendingReturn,
    reset,
  };
}
