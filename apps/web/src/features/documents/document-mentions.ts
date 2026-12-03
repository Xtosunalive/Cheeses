import { type DocumentMentionedConcept, normalizeTerm } from "@cheeses/shared";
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
 */
export function computeTargetConceptMap(
  enrichedMentions: readonly DocumentMentionEntry[],
): Map<string, DocumentConceptTokenInfo> {
  const map = new Map<string, DocumentConceptTokenInfo>();
  for (const entry of enrichedMentions) {
    const info: DocumentConceptTokenInfo = {
      entityKey: entry.entityKey,
      name: entry.item.name,
      colorIndex: entry.colorIndex,
      kind: entry.item.kind,
    };
    const nameNorm = normalizeTerm(entry.item.name);
    if (nameNorm) map.set(nameNorm, info);
    if (entry.item.pending_key) {
      map.set(normalizeTerm(entry.item.pending_key), info);
    }
    for (const rawTarget of entry.item.matched_targets ?? []) {
      const norm = normalizeTerm(rawTarget);
      if (norm) map.set(norm, info);
    }
  }
  return map;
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
