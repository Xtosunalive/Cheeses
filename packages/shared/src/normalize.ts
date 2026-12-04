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

/**
 * 关系永久驳回指纹（契约 06 §2.2，1.0 新增）：
 * Format: "relation:" + normalizeTerm(source) + "|" + relationType + "|" + normalizeTerm(target)
 */
export function relationFingerprint(
  sourceName: string,
  relationType: string,
  targetName: string,
): string {
  return `relation:${normalizeTerm(sourceName)}|${relationType}|${normalizeTerm(targetName)}`;
}
