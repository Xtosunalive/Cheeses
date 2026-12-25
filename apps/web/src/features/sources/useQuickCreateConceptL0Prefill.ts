import { getExpectedLibraryId, getLibraryGeneration } from "@/lib/api-client-core";
import { v38ApiClient } from "@/lib/api-client-v38";
import { MAX_SUMMARY_LENGTH } from "@cheeses/shared";
import { useCallback, useEffect, useRef, useState } from "react";

export interface UseQuickCreateConceptL0PrefillOptions {
  documentId: string;
  lineNo?: number;
  locator?: string;
}

function extractStartLineFromLocator(lineNo?: number, locator?: string): number | null {
  if (typeof lineNo === "number" && Number.isInteger(lineNo) && lineNo >= 1) {
    return lineNo;
  }
  if (!locator) return null;
  const match = /L(\d+)/i.exec(locator);
  if (!match) return null;
  const parsed = Number.parseInt(match[1] ?? "", 10);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
}

/**
 * 划词快速新建概念 L0 简介自动预填（v3.9 W3）：
 * - 打开或切换文档/行号时只读查询 `GET /api/documents/:id/summary-at-line?line=N`；
 * - 使用 `AbortController` + 请求序（seq）+ `(libraryGeneration, libraryId, documentId, line)` 四重校验防串态；
 * - 仅当 `status === "ready"` 且 `l0` 非空、且用户未手工输入且当前简介为空时回填（截断至 `MAX_SUMMARY_LENGTH`）；
 * - 无 L0、异常或中止时静默留空，绝不弹错或覆盖用户草稿。
 */
export function useQuickCreateConceptL0Prefill({
  documentId,
  lineNo,
  locator,
}: UseQuickCreateConceptL0PrefillOptions) {
  const [summary, setSummary] = useState("");
  const summaryDirtyRef = useRef(false);
  const summaryValueRef = useRef("");
  const requestSeqRef = useRef(0);
  const activeKeyRef = useRef<string>("");

  const resolvedLine = extractStartLineFromLocator(lineNo, locator);
  const libraryGeneration = getLibraryGeneration();
  const libraryId = getExpectedLibraryId();
  const targetKey = `${libraryGeneration}:${libraryId ?? ""}:${documentId}:${resolvedLine ?? ""}`;

  const handleSummaryChange = useCallback((next: string) => {
    summaryDirtyRef.current = true;
    summaryValueRef.current = next;
    setSummary(next);
  }, []);

  useEffect(() => {
    activeKeyRef.current = targetKey;
    requestSeqRef.current += 1;
    const seq = requestSeqRef.current;

    // 切换文档/行号/库时，若用户尚未手工编辑简介，清空自动预填内容以便新源重新预填
    if (!summaryDirtyRef.current && summaryValueRef.current !== "") {
      summaryValueRef.current = "";
      setSummary("");
    }

    if (!documentId || resolvedLine === null) {
      return;
    }

    const controller = new AbortController();

    void v38ApiClient
      .getDocumentSummaryAtLine(documentId, resolvedLine, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        if (requestSeqRef.current !== seq) return;
        if (activeKeyRef.current !== targetKey) return;
        if (getLibraryGeneration() !== libraryGeneration || getExpectedLibraryId() !== libraryId) {
          return;
        }
        if (res.status !== "ready") return;
        const rawL0 = res.l0?.trim();
        if (!rawL0) return;
        if (summaryDirtyRef.current || summaryValueRef.current.trim() !== "") return;

        const truncated = Array.from(rawL0).slice(0, MAX_SUMMARY_LENGTH).join("");
        summaryValueRef.current = truncated;
        setSummary(truncated);
      })
      .catch(() => {
        // 静默留空，绝不向用户弹错或覆盖草稿
      });

    return () => {
      controller.abort();
      requestSeqRef.current += 1;
    };
  }, [documentId, resolvedLine, targetKey, libraryGeneration, libraryId]);

  return {
    summary,
    handleSummaryChange,
  };
}
