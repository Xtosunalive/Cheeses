import { parseLocatorLine } from "@/lib/locator-label";
import type { EvidenceWithStatus } from "@cheeses/shared";
import { useEffect } from "react";

export type DriftProjection = ReturnType<typeof resolveDriftProjection>;

export interface ManualDriftSelection {
  readonly locator: string;
  readonly lineNo: number;
  readonly excerpt: string;
  readonly sourceContentHash: string | null;
}

export interface SelectableSourceLine {
  readonly lineNo: number;
  readonly locator: string;
  readonly text: string;
}

export const MAX_PICKER_VISIBLE_LINES = 200;

export function resolveDriftProjection(evidence: EvidenceWithStatus) {
  const driftDiff = evidence.drift_diff;
  const targetLocator = driftDiff?.current_locator ?? evidence.locator;
  return {
    storedText: driftDiff?.stored_excerpt ?? evidence.excerpt,
    currentText: driftDiff?.current_excerpt ?? null,
    targetLocator,
    unresolvedTarget: (driftDiff?.current_locator ?? null) === null,
    lineNo: parseLocatorLine(targetLocator),
    currentSourceHash: driftDiff?.current_content_hash ?? null,
  };
}

export function applyManualDriftSelection(
  base: DriftProjection,
  selection: ManualDriftSelection | null,
): DriftProjection {
  if (!selection) return base;
  return {
    ...base,
    currentText: selection.excerpt,
    targetLocator: selection.locator,
    unresolvedTarget: false,
    lineNo: selection.lineNo,
    currentSourceHash: selection.sourceContentHash ?? base.currentSourceHash,
  };
}

export function extractSelectableSourceLines(
  markdown: string,
  query: string,
): { readonly items: SelectableSourceLine[]; readonly totalMatched: number } {
  const normalizedQuery = query.trim().toLowerCase();
  const lines = markdown.split(/\r?\n/);
  const matched: SelectableSourceLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    const text = (lines[i] ?? "").trim();
    if (!text) continue;
    const lineNo = i + 1;
    const locator = `L${lineNo}`;
    if (
      normalizedQuery &&
      !locator.toLowerCase().includes(normalizedQuery) &&
      !text.toLowerCase().includes(normalizedQuery)
    ) {
      continue;
    }
    matched.push({ lineNo, locator, text });
  }
  return {
    items: matched.slice(0, MAX_PICKER_VISIBLE_LINES),
    totalMatched: matched.length,
  };
}

export function useClearDraftWhenTargetUnresolved(
  unresolvedTarget: boolean,
  clearDraft: () => void,
) {
  useEffect(() => {
    if (unresolvedTarget) clearDraft();
  }, [clearDraft, unresolvedTarget]);
}
