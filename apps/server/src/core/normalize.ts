import { type DecisionEntry, conceptFingerprint, normalizeTerm } from "@cheeses/shared";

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
