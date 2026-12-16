import { type Concept, isCertifiedValidConcept, normalizeTerm } from "@cheeses/shared";

export interface WikilinkLookupIndex {
  readonly certifiedByNameNorm: Map<string, Concept[]>;
  readonly certifiedByAliasNorm: Map<string, Concept[]>;
  readonly evidenceByDocLine: Map<string, Concept[]>;
  readonly conceptNormTerms: Map<string, Set<string>>;
}

function pushUniqueConcept(map: Map<string, Concept[]>, key: string, concept: Concept): void {
  let bucket = map.get(key);
  if (!bucket) {
    bucket = [];
    map.set(key, bucket);
  }
  if (!bucket.some((existing) => existing.id === concept.id)) {
    bucket.push(concept);
  }
}

/** 构建已认证有效概念的多概念查找表（名称/别名/行级证据索引），避免同名概念互相覆盖。 */
export function buildWikilinkLookupIndex(
  certifiedConcepts: readonly Concept[],
): WikilinkLookupIndex {
  const validCertified = certifiedConcepts.filter(
    (c) => isCertifiedValidConcept(c) && c.lifecycle === "active",
  );
  const certifiedByNameNorm = new Map<string, Concept[]>();
  const certifiedByAliasNorm = new Map<string, Concept[]>();
  const evidenceByDocLine = new Map<string, Concept[]>();
  const conceptNormTerms = new Map<string, Set<string>>();

  for (const concept of validCertified) {
    const terms = new Set<string>();
    const normName = normalizeTerm(concept.name);
    if (normName) {
      terms.add(normName);
      pushUniqueConcept(certifiedByNameNorm, normName, concept);
    }
    for (const alias of concept.aliases) {
      const normAlias = normalizeTerm(alias);
      if (normAlias) {
        terms.add(normAlias);
        pushUniqueConcept(certifiedByAliasNorm, normAlias, concept);
      }
    }
    conceptNormTerms.set(concept.id, terms);

    for (const ev of concept.evidence) {
      const lineMatch = /^L?(\d+)$/i.exec(ev.locator.trim());
      if (!lineMatch?.[1]) continue;
      const normalizedLocator = `L${Number.parseInt(lineMatch[1], 10)}`;
      pushUniqueConcept(evidenceByDocLine, `${ev.document_id}::${normalizedLocator}`, concept);
    }
  }

  return {
    certifiedByNameNorm,
    certifiedByAliasNorm,
    evidenceByDocLine,
    conceptNormTerms,
  };
}

/** 名称精确命中优先于别名命中。 */
export function resolveLookupCandidates(index: WikilinkLookupIndex, normTarget: string): Concept[] {
  const byName = index.certifiedByNameNorm.get(normTarget);
  if (byName && byName.length > 0) {
    return byName;
  }
  return index.certifiedByAliasNorm.get(normTarget) ?? [];
}
