import {
  type DecisionEntry,
  type DocumentAmbiguousWikilink,
  type DocumentMentionedConcept,
  type Evidence,
  type SourceDocument,
  type WikilinkOccurrence,
  normalizeTerm,
} from "@cheeses/shared";
import { isRejectedConcept } from "../../core/normalize.js";
import type { DiscoveredDocumentResult } from "./types.js";
import { type WikilinkLookupIndex, resolveLookupCandidates } from "./wikilink-lookup-index.js";

export interface PendingBucket {
  readonly pending_key: string;
  readonly name: string;
  readonly evidence: Evidence[];
  readonly seenEvidenceKeys: Set<string>;
}

/** 逐篇扫描 wikilinks：行级证据绑定 → 已认证匹配/同名消歧 → 拒绝指纹过滤 → 待确认桶累计。 */
export function scanDocumentWikilinks(input: {
  readonly doc: SourceDocument;
  readonly wikilinks: WikilinkOccurrence[];
  readonly lookupIndex: WikilinkLookupIndex;
  readonly decisions: readonly DecisionEntry[];
  readonly pendingByKey: Map<string, PendingBucket>;
  readonly isDocumentLinkTarget?: (sourceRelativePath: string, rawTarget: string) => boolean;
}): DiscoveredDocumentResult {
  const { doc, wikilinks, lookupIndex, decisions, pendingByKey, isDocumentLinkTarget } = input;
  const ambiguousWikilinks: DocumentAmbiguousWikilink[] = [];
  const seenAmbiguous = new Set<string>();
  const mentionsByEntity = new Map<
    string,
    {
      mention: DocumentMentionedConcept;
      lines: Set<number>;
      matchedTargets: Set<string>;
    }
  >();

  const recordMention = (
    entityKey: string,
    mentionBase: DocumentMentionedConcept,
    line: number,
    rawTarget: string,
  ) => {
    const existing = mentionsByEntity.get(entityKey);
    if (existing) {
      existing.lines.add(line);
      existing.matchedTargets.add(rawTarget);
    } else {
      mentionsByEntity.set(entityKey, {
        mention: mentionBase,
        lines: new Set([line]),
        matchedTargets: new Set([rawTarget]),
      });
    }
  };

  for (const wl of wikilinks) {
    const normTarget = normalizeTerm(wl.target);
    if (!normTarget) continue;
    const locator = `L${wl.line}`;

    const boundOnLine = (lookupIndex.evidenceByDocLine.get(`${doc.id}::${locator}`) ?? []).filter(
      (c) => lookupIndex.conceptNormTerms.get(c.id)?.has(normTarget),
    );
    if (boundOnLine.length > 0) {
      for (const boundConcept of boundOnLine) {
        recordMention(
          `certified::${boundConcept.id}`,
          {
            kind: "certified",
            id: boundConcept.id,
            name: boundConcept.name,
            summary: boundConcept.summary,
            locator,
            excerpt: wl.excerpt,
          },
          wl.line,
          wl.target,
        );
      }
      continue;
    }

    const candidates = resolveLookupCandidates(lookupIndex, normTarget);
    if (candidates.length === 1) {
      const matchedCertified = candidates[0]!;
      recordMention(
        `certified::${matchedCertified.id}`,
        {
          kind: "certified",
          id: matchedCertified.id,
          name: matchedCertified.name,
          summary: matchedCertified.summary,
          locator,
          excerpt: wl.excerpt,
        },
        wl.line,
        wl.target,
      );
      continue;
    }
    if (candidates.length >= 2) {
      const ambKey = `${wl.line}::${normTarget}`;
      if (!seenAmbiguous.has(ambKey)) {
        seenAmbiguous.add(ambKey);
        ambiguousWikilinks.push({
          line: wl.line,
          target: wl.target,
          candidates: candidates.map((c) => ({
            id: c.id,
            name: c.name,
            summary: c.summary,
          })),
        });
      }
      continue;
    }

    if (isRejectedConcept(decisions, wl.target, doc.id, doc.content_hash)) {
      continue;
    }

    if (isDocumentLinkTarget?.(doc.relative_path, wl.target)) {
      continue;
    }

    const pendingKey = normTarget;
    let pendingBucket = pendingByKey.get(pendingKey);
    if (!pendingBucket) {
      pendingBucket = {
        pending_key: pendingKey,
        name: wl.target,
        evidence: [],
        seenEvidenceKeys: new Set<string>(),
      };
      pendingByKey.set(pendingKey, pendingBucket);
    }

    const evidenceKey = `${doc.id}::${locator}::${wl.excerpt}`;
    if (!pendingBucket.seenEvidenceKeys.has(evidenceKey)) {
      pendingBucket.seenEvidenceKeys.add(evidenceKey);
      pendingBucket.evidence.push({
        document_id: doc.id,
        relative_path: doc.relative_path,
        content_hash: doc.content_hash,
        locator,
        excerpt: wl.excerpt,
      });
    }

    recordMention(
      `pending::${pendingKey}`,
      {
        kind: "pending",
        pending_key: pendingKey,
        name: pendingBucket.name,
        locator,
        excerpt: wl.excerpt,
      },
      wl.line,
      wl.target,
    );
  }

  const mentionedConcepts: DocumentMentionedConcept[] = [...mentionsByEntity.values()].map(
    ({ mention, lines, matchedTargets }) => ({
      ...mention,
      lines: [...lines].sort((a, b) => a - b),
      matched_targets: [...matchedTargets],
    }),
  );

  return {
    document_id: doc.id,
    wikilinks,
    mentioned_concepts: mentionedConcepts,
    ambiguous_wikilinks: ambiguousWikilinks,
  };
}
