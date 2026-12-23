import { getExpectedLibraryId, getLibraryGeneration } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { AuthStatusResponse, PassageRecord } from "@cheeses/shared";
import type { QueryClient } from "@tanstack/react-query";

/**
 * v3.7 W5「对照原文」出处返回路径（UI-R21-05「返回可接着看原结果」；签收样稿机制
 * 去演示化）：浏览器历史只存随机标记与最小上下文（查询词、库代际、读者、原段身份）。
 * 刷新、换查询、切库或换读者后旧标记即失效；原段按身份四元组（id/文档/根/哈希）在
 * 本轮可见结果中核验后才恢复选中，绝不静默跳转到已失效目标（AC-R21-06）。
 */

interface ComparisonReturn {
  token: string;
  query: string;
  /** 创建时的库/读者上下文（期望库 ID、库代际、读者 ID）；变化即失效。 */
  contextKey: string;
  passageId: string;
  documentId: string;
  passageHash: string;
  sourceRoot: string;
  startLine: number;
  endLine: number;
  targetEvidenceId: string;
}

let pending: ComparisonReturn | undefined;

function contextKey(client: QueryClient): string {
  const auth = client.getQueryData<AuthStatusResponse>(queryKeys.authStatus);
  return JSON.stringify([
    getExpectedLibraryId(),
    getLibraryGeneration(),
    auth?.user?.user_id ?? null,
  ]);
}

export function rememberComparison(
  client: QueryClient,
  passage: PassageRecord,
  query: string,
  targetEvidenceId: string,
): void {
  const token = typeof crypto.randomUUID === "function" ? crypto.randomUUID() : null;
  if (!token) return;
  window.history.replaceState({ ...window.history.state, chez37Return: token }, "");
  pending = {
    token,
    query,
    contextKey: contextKey(client),
    passageId: passage.passage_id,
    documentId: passage.document_id,
    passageHash: passage.passage_hash,
    sourceRoot: passage.source_root,
    startLine: passage.start_line,
    endLine: passage.end_line,
    targetEvidenceId,
  };
}

/** 读取未消费的返回标记（核验历史令牌与库/读者上下文；不消费）。 */
export function peekComparisonReturn(client: QueryClient): ComparisonReturn | null {
  if (!pending || window.history.state?.chez37Return !== pending.token) return null;
  if (pending.contextKey !== contextKey(client)) return null;
  return pending;
}

/**
 * 消费返回标记（一次性）。原段须在本轮可见结果中按身份四元组核验通过才恢复；
 * 查询已失效或原段不在结果中时静默丢弃（工作台已按当前查询呈现，旧目标不跳转）。
 */
export function consumeComparisonReturn(
  client: QueryClient,
  passages: readonly PassageRecord[],
): { passageId: string; targetEvidenceId: string } | null {
  const saved = peekComparisonReturn(client);
  pending = undefined;
  if (!saved) return null;
  const match = passages.find(
    (item) =>
      item.passage_id === saved.passageId &&
      item.document_id === saved.documentId &&
      item.source_root === saved.sourceRoot &&
      item.passage_hash === saved.passageHash &&
      item.start_line === saved.startLine &&
      item.end_line === saved.endLine,
  );
  if (!match) return null;
  return { passageId: saved.passageId, targetEvidenceId: saved.targetEvidenceId };
}

export function clearComparisonReturn(): void {
  pending = undefined;
}
