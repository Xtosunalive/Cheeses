import {
  type DecisionEntry,
  conceptFingerprint,
  normalizeTerm,
  relationFingerprint,
} from "@cheeses/shared";

export { conceptFingerprint, normalizeTerm };

/**
 * Checks whether a discovered term in a specific document version is permanently suppressed
 * by an entry in `ontology/decisions.yaml`.
 *
 * Exact spec rule (docs/03 §2.4):
 * entry.kind === "concept"
 * && entry.fingerprint === ("concept:" + normalizeTerm(termName))
 * && entry.document_id === documentId
 * && entry.document_hash === documentHash
 */
export function isRejectedConcept(
  decisions: readonly DecisionEntry[],
  termName: string,
  documentId: string,
  documentHash: string,
): boolean {
  const targetFingerprint = conceptFingerprint(termName);
  return decisions.some(
    (entry) =>
      entry.kind === "concept" &&
      entry.fingerprint === targetFingerprint &&
      entry.document_id === documentId &&
      entry.document_hash === documentHash,
  );
}

/**
 * Constructs a canonical DecisionEntry for rejecting a pending concept candidate.
 */
export function buildRejectionDecision(
  termName: string,
  documentId: string,
  documentHash: string,
  rejectedAt: string = new Date().toISOString(),
): DecisionEntry {
  return {
    kind: "concept",
    fingerprint: conceptFingerprint(termName),
    document_id: documentId,
    document_hash: documentHash,
    rejected_at: rejectedAt,
  };
}

/** 判断某条候选关系是否被 `decisions.yaml` 永久驳回（不绑定文档，命中即永拒）。 */
export function isRejectedRelation(
  decisions: readonly DecisionEntry[],
  sourceName: string,
  relationType: string,
  targetName: string,
): boolean {
  const targetFingerprint = relationFingerprint(sourceName, relationType, targetName);
  return decisions.some(
    (entry) => entry.kind === "relation" && entry.fingerprint === targetFingerprint,
  );
}

/** 构造关系永久驳回 DecisionEntry（`rejected_at` 可注入以便测试确定性）。 */
export function buildRelationRejectionDecision(
  sourceName: string,
  relationType: string,
  targetName: string,
  rejectedAt: string = new Date().toISOString(),
): DecisionEntry {
  return {
    kind: "relation",
    fingerprint: relationFingerprint(sourceName, relationType, targetName),
    rejected_at: rejectedAt,
  };
}
