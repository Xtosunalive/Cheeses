import { getExpectedLibraryId, getLibraryGeneration } from "@/lib/api-client-core";
import { extractStartLineFromLocator, useOnDemandSummaryAtLine } from "@/lib/use-summary-at-line";

export interface UseQuickCreateConceptL0PrefillOptions {
  documentId: string;
  lineNo?: number;
  locator?: string;
}

/**
 * 划词快速新建概念简介按需预填（v3.10 W3）：
 * - 打开或切换文档/行号时静默发起 1 次 `POST /api/documents/:id/summary-at-line/generate`（`force: false`）；
 * - 命中缓存秒填、未命中带轻 loading（`isGenerating`），截断至 `MAX_SUMMARY_LENGTH`；
 * - 用户一旦输入（`handleSummaryChange`），立即标记脏并 `abort()` 在途请求，绝不覆盖手写内容；
 * - 提供 `handleRegenerate` 发送 `force: true` 覆盖简介；
 * - 未配置对话模型（`unauthorized`）或文档排除/无匹配（`no_match`）时静默留空且不展示重新生成按钮。
 */
export function useQuickCreateConceptL0Prefill({
  documentId,
  lineNo,
  locator,
}: UseQuickCreateConceptL0PrefillOptions) {
  const resolvedLine = extractStartLineFromLocator(lineNo, locator);
  const libraryGeneration = getLibraryGeneration();
  const libraryId = getExpectedLibraryId();
  const sessionKey = `${libraryGeneration}:${libraryId ?? ""}`;

  const state = useOnDemandSummaryAtLine({
    sessionKey,
    documentId,
    lineNo: resolvedLine,
    autoTrigger: Boolean(documentId && resolvedLine !== null),
    clearOnTargetChange: true,
  });

  return {
    summary: state.summary,
    isGenerating: state.isGenerating,
    canRegenerate: state.canRegenerate,
    handleSummaryChange: state.handleSummaryChange,
    handleRegenerate: state.handleRegenerate,
  };
}
