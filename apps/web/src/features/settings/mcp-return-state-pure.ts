import type { ContextLayerDetailLevel } from "@cheeses/shared";

/** 往返状态作用域：用于校验回跳时账号、知识库与代次是否仍一致。 */
export interface McpReturnScope {
  readonly accountId: string | null;
  readonly libraryId: string | null;
  readonly libraryGeneration: number;
}

/** 设置 → MCP「检索测试」跳往文档后的轻量内存往返快照（不存结果数组、原文或令牌）。 */
export interface McpReturnSnapshot {
  readonly accountId: string | null;
  readonly libraryId: string | null;
  readonly libraryGeneration: number;
  readonly mode?: "all" | "passage";
  readonly queryInput: string;
  readonly submittedQuery: string;
  readonly detailLevel: ContextLayerDetailLevel;
  readonly targetPassageId: string;
  readonly documentId: string;
  readonly startLine: number;
  readonly scrollTop: number;
}

/** 一次性消费往返快照的结果。 */
export interface ConsumeMcpReturnSnapshotResult {
  readonly restorable: McpReturnSnapshot | null;
  readonly nextSnapshot: null;
}

/** 创建规范化只读往返快照；若 `submittedQuery` 为空则返回 `null`。 */
export function createMcpReturnSnapshot(input: McpReturnSnapshot): McpReturnSnapshot | null {
  const submittedQuery = input.submittedQuery.trim();
  if (submittedQuery.length === 0) {
    return null;
  }
  return {
    accountId: input.accountId ?? null,
    libraryId: input.libraryId ?? null,
    libraryGeneration: input.libraryGeneration,
    ...(input.mode ? { mode: input.mode } : {}),
    queryInput: input.queryInput,
    submittedQuery,
    detailLevel: input.detailLevel,
    targetPassageId: input.targetPassageId,
    documentId: input.documentId,
    startLine: Number.isFinite(input.startLine) ? Math.max(1, Math.trunc(input.startLine)) : 1,
    scrollTop: Number.isFinite(input.scrollTop) ? Math.max(0, input.scrollTop) : 0,
  };
}

/** 校验快照是否在当前账号、知识库与代次下可安全恢复。 */
export function canRestoreMcpReturnSnapshot(
  snapshot: McpReturnSnapshot | null,
  scope: McpReturnScope,
): snapshot is McpReturnSnapshot {
  if (snapshot === null) {
    return false;
  }
  return (
    snapshot.accountId === scope.accountId &&
    snapshot.libraryId === scope.libraryId &&
    snapshot.libraryGeneration === scope.libraryGeneration &&
    snapshot.submittedQuery.trim().length > 0
  );
}

/** 一次性消费快照：无论校验成功还是失效均清空（返回 `nextSnapshot: null`）。 */
export function consumeMcpReturnSnapshot(
  snapshot: McpReturnSnapshot | null,
  scope: McpReturnScope,
): ConsumeMcpReturnSnapshotResult {
  return {
    restorable: canRestoreMcpReturnSnapshot(snapshot, scope) ? snapshot : null,
    nextSnapshot: null,
  };
}
