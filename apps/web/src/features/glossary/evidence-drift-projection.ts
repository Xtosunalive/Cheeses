import type { EvidenceWithStatus } from "@cheeses/shared";
import { useEffect } from "react";
import { parseEvidenceLineNo } from "./evidence-line";

export type DriftProjection = ReturnType<typeof resolveDriftProjection>;

export function resolveDriftProjection(evidence: EvidenceWithStatus) {
  const driftDiff = evidence.drift_diff;
  const targetLocator = driftDiff?.current_locator ?? evidence.locator;
  return {
    storedText: driftDiff?.stored_excerpt ?? evidence.excerpt,
    currentText: driftDiff?.current_excerpt ?? null,
    targetLocator,
    unresolvedTarget: (driftDiff?.current_locator ?? null) === null,
    lineNo: parseEvidenceLineNo(targetLocator),
    currentSourceHash: driftDiff?.current_content_hash ?? null,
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
