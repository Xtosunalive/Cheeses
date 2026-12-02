/**
 * Canonical term normalization function shared across discovery, validation,
 * and decisions.yaml rejection fingerprint matching.
 *
 * Pipeline: trim -> collapse whitespace -> lowercase -> Unicode NFKC
 */
export function normalizeTerm(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase().normalize("NFKC");
}

/**
 * Generates the canonical concept fingerprint stored in ontology/decisions.yaml.
 * Format: "concept:" + normalizeTerm(raw)
 */
export function conceptFingerprint(raw: string): string {
  return `concept:${normalizeTerm(raw)}`;
}
