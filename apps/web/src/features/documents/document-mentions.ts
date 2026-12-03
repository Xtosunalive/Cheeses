import {
  type DocumentLineBinding,
  type DocumentMentionedConcept,
  normalizeTerm,
} from "@cheeses/shared";
import type { DocumentConceptTokenInfo, PlainTextConceptTarget } from "./wikilink-utils";

export interface DocumentMentionEntry {
  item: DocumentMentionedConcept;
  entityKey: string;
  colorIndex: number;
  lines: number[];
}

function parseLocatorLine(locator?: string | null): number | null {
  if (!locator) return null;
  const match = /^L?(\d+)$/i.exec(locator.trim());
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function getMentionEntityKey(item: DocumentMentionedConcept): string {
  if (item.kind === "certified" && item.id) {
    return `certified::${item.id}`;
  }
  return `pending::${item.pending_key ?? normalizeTerm(item.name)}`;
}

function getMentionLines(item: DocumentMentionedConcept): number[] {
  if (item.lines && item.lines.length > 0) {
    return item.lines;
  }
  const parsed = parseLocatorLine(item.locator);
  return parsed ? [parsed] : [];
}

/**
 * Sort pending concepts ahead of certified concepts; within each group sort
 * strictly ascending by first line number, then assign palette color indexes
 * in final order (AC-R5-02: distinct color per concept, shared across aliases).
 */
export function computeEnrichedMentions(
  mentionedConcepts: readonly DocumentMentionedConcept[],
): DocumentMentionEntry[] {
  const sorted = [...mentionedConcepts].sort((a, b) => {
    if (a.kind !== b.kind) {
      return a.kind === "pending" ? -1 : 1;
    }
    const lineA = getMentionLines(a)[0] ?? Number.MAX_SAFE_INTEGER;
    const lineB = getMentionLines(b)[0] ?? Number.MAX_SAFE_INTEGER;
    if (lineA !== lineB) {
      return lineA - lineB;
    }
    return a.name.localeCompare(b.name, "zh-CN");
  });

  return sorted.map((item, idx) => ({
    item,
    entityKey: getMentionEntityKey(item),
    colorIndex: idx,
    lines: getMentionLines(item),
  }));
}

/**
 * Map normalized wikilink target -> concept identity & assigned palette color.
 * Ensures canonical name and aliases (e.g. [[Apache Kafka]] & [[Kafka]]) share the EXACT same color.
 * When multiple concepts in the same document share a normalized term (homonyms), that term is
 * intentionally omitted from the global fallback map so per-line `line_bindings` stay authoritative.
 */
export function computeTargetConceptMap(
  enrichedMentions: readonly DocumentMentionEntry[],
): Map<string, DocumentConceptTokenInfo> {
  const map = new Map<string, DocumentConceptTokenInfo>();
  const ambiguousTerms = new Set<string>();

  const register = (norm: string, info: DocumentConceptTokenInfo) => {
    if (!norm) return;
    if (ambiguousTerms.has(norm)) return;
    const existing = map.get(norm);
    if (existing && existing.entityKey !== info.entityKey) {
      map.delete(norm);
      ambiguousTerms.add(norm);
      return;
    }
    map.set(norm, info);
  };

  for (const entry of enrichedMentions) {
    const info: DocumentConceptTokenInfo = {
      entityKey: entry.entityKey,
      name: entry.item.name,
      colorIndex: entry.colorIndex,
      kind: entry.item.kind,
    };
    register(normalizeTerm(entry.item.name), info);
    if (entry.item.pending_key) {
      register(normalizeTerm(entry.item.pending_key), info);
    }
    for (const rawTarget of entry.item.matched_targets ?? []) {
      register(normalizeTerm(rawTarget), info);
    }
  }
  return map;
}

/**
 * Per-line exact concept binding lookup (`lineNo -> normTerm -> DocumentConceptTokenInfo`),
 * built from backend `line_bindings` so homonymous concepts on L5 vs L20 get distinct colors
 * and reading cards without cross-contamination (ADR-038 / AC-R3-03).
 */
export function computeLineBindingMap(
  lineBindings: Record<string, DocumentLineBinding[]> | undefined,
  enrichedMentions: readonly DocumentMentionEntry[],
): Map<number, Map<string, DocumentConceptTokenInfo>> {
  const result = new Map<number, Map<string, DocumentConceptTokenInfo>>();
  if (!lineBindings) return result;

  const entryByEntityKey = new Map<string, DocumentMentionEntry>();
  for (const entry of enrichedMentions) {
    entryByEntityKey.set(entry.entityKey, entry);
  }

  for (const [locator, bindings] of Object.entries(lineBindings)) {
    const lineNo = parseLocatorLine(locator);
    if (!lineNo) continue;
    let termMap = result.get(lineNo);
    if (!termMap) {
      termMap = new Map<string, DocumentConceptTokenInfo>();
      result.set(lineNo, termMap);
    }
    for (const binding of bindings) {
      const entityKey =
        binding.kind === "certified" && binding.concept_id
          ? `certified::${binding.concept_id}`
          : `pending::${binding.pending_key ?? normalizeTerm(binding.name)}`;
      const entry = entryByEntityKey.get(entityKey);
      const info: DocumentConceptTokenInfo = {
        entityKey,
        name: binding.name,
        colorIndex: entry?.colorIndex ?? 0,
        kind: binding.kind,
      };
      const terms = [binding.name, ...binding.matched_terms];
      for (const rawTerm of terms) {
        const norm = normalizeTerm(rawTerm);
        if (norm && !termMap.has(norm)) {
          termMap.set(norm, info);
        }
      }
    }
  }
  return result;
}

export function computePlainTextConcepts(
  enrichedMentions: readonly DocumentMentionEntry[],
): PlainTextConceptTarget[] {
  const list: PlainTextConceptTarget[] = [];
  for (const entry of enrichedMentions) {
    const hasEvidenceLines = (entry.item.evidence_lines?.length ?? 0) > 0;
    if (entry.item.match_source === "evidence" || hasEvidenceLines) {
      const terms = entry.item.matched_targets?.length
        ? entry.item.matched_targets
        : [entry.item.name];
      list.push({
        entityKey: entry.entityKey,
        name: entry.item.name,
        colorIndex: entry.colorIndex,
        kind: entry.item.kind,
        terms,
        evidenceLines: entry.item.evidence_lines,
      });
    }
  }
  return list;
}

export function computeDocCertifiedEntityById(
  enrichedMentions: readonly DocumentMentionEntry[],
): Map<string, { entityKey: string; colorIndex: number; name: string }> {
  const map = new Map<string, { entityKey: string; colorIndex: number; name: string }>();
  for (const entry of enrichedMentions) {
    if (entry.item.kind === "certified" && entry.item.id) {
      map.set(entry.item.id, {
        entityKey: entry.entityKey,
        colorIndex: entry.colorIndex,
        name: entry.item.name,
      });
    }
  }
  return map;
}
