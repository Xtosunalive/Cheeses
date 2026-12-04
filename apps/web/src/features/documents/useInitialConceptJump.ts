import { useEffect, useRef } from "react";
import type { DocumentMentionEntry } from "./document-mentions";

/**
 * 4A：从概念详情直跳行号时自动激活对应概念高亮并定位目标行（无匹配概念则聚焦琥珀行）。
 * 从 DocumentDetailView 拆出保持单组件 ≤400 行。
 */
export function useInitialConceptJump(input: {
  readonly documentId: string;
  readonly initialLine?: number;
  readonly fromConceptId?: string;
  readonly detailLoaded: boolean;
  readonly enrichedMentions: DocumentMentionEntry[];
  readonly setJumpLine: (line: number | null) => void;
  readonly setActiveEntityKey: (key: string | null) => void;
  readonly setActiveLineIndex: (idx: number) => void;
}): void {
  const { documentId, initialLine, fromConceptId, detailLoaded, enrichedMentions } = input;
  const appliedInitialJumpRef = useRef<string | null>(null);
  useEffect(() => {
    const jumpKey = `${documentId}:${initialLine ?? ""}:${fromConceptId ?? ""}`;
    if (!detailLoaded || appliedInitialJumpRef.current === jumpKey) return;
    appliedInitialJumpRef.current = jumpKey;

    input.setJumpLine(initialLine ?? null);
    if (fromConceptId) {
      const entityKey = `certified::${fromConceptId}`;
      const matched = enrichedMentions.find((e) => e.entityKey === entityKey);
      if (matched) {
        input.setActiveEntityKey(entityKey);
        const lineIdx = initialLine ? matched.lines.indexOf(initialLine) : -1;
        input.setActiveLineIndex(lineIdx >= 0 ? lineIdx : 0);
        return;
      }
    }
    if (initialLine) {
      input.setActiveEntityKey(null);
      input.setActiveLineIndex(0);
    }
  }, [documentId, initialLine, fromConceptId, detailLoaded, enrichedMentions, input]);
}
