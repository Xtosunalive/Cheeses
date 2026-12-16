import type {
  Concept,
  DocumentAmbiguousWikilink,
  DocumentMentionedConcept,
  Evidence,
  PendingConcept,
  WikilinkOccurrence,
} from "@cheeses/shared";
import { isCertifiedValidConcept, normalizeTerm } from "@cheeses/shared";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { isRejectedConcept } from "../../core/normalize.js";
import type {
  DiscoverInput,
  DiscoverOutput,
  DiscoveredDocumentResult,
  DiscovererPort,
} from "./types.js";
import { extractWikilinksFromMarkdown } from "./wikilink-ast-extract.js";

/**
 * 0.1 read-only AST wikilink discoverer built on `unified` + `remark-parse`.
 * - Walks mdast and automatically skips `code` and `inlineCode` nodes so code examples
 *   like `` `[[假示例]]` `` or fenced code blocks are never treated as wikilinks.
 * - Parses `[[目标]]` and `[[目标|别名]]` (including CJK titles), producing exact 1-based
 *   line locators `L<n>` and trimmed source line excerpts (<= 300 chars).
 * - Matches against certified concepts by `normalizeTerm(name)` or `normalizeTerm(alias)`.
 * - Filters unmatched terms through `decisions.yaml` via `isRejectedConcept`.
 * - NEVER synthesizes co-occurrence or pending relations.
 */
export class RemarkWikilinkDiscoverer implements DiscovererPort {
  private readonly parser = unified().use(remarkParse);
  /** 按 (document_id, content_hash) 缓存纯 AST 双链提取结果，每轮 discover 原子替换防内存泄漏（F8）。 */
  private wikilinkCache = new Map<
    string,
    { readonly content_hash: string; readonly wikilinks: WikilinkOccurrence[] }
  >();

  extractWikilinks(markdown: string): WikilinkOccurrence[] {
    return extractWikilinksFromMarkdown(this.parser, markdown);
  }

  discover(input: DiscoverInput): DiscoverOutput {
    // M6 (ADR-038 / AC-R3-01): Build multi-concept lookup tables so homonymous active
    // certified concepts (e.g. two `token` concepts) never overwrite each other.
    const validCertified = input.certifiedConcepts.filter(
      (c) => isCertifiedValidConcept(c) && c.lifecycle === "active",
    );

    const certifiedByNameNorm = new Map<string, Concept[]>();
    const certifiedByAliasNorm = new Map<string, Concept[]>();
    const evidenceByDocLine = new Map<string, Concept[]>();
    const conceptNormTerms = new Map<string, Set<string>>();

    const pushUnique = (map: Map<string, Concept[]>, key: string, concept: Concept) => {
      let bucket = map.get(key);
      if (!bucket) {
        bucket = [];
        map.set(key, bucket);
      }
      if (!bucket.some((existing) => existing.id === concept.id)) {
        bucket.push(concept);
      }
    };

    for (const concept of validCertified) {
      const terms = new Set<string>();
      const normName = normalizeTerm(concept.name);
      if (normName) {
        terms.add(normName);
        pushUnique(certifiedByNameNorm, normName, concept);
      }
      for (const alias of concept.aliases) {
        const normAlias = normalizeTerm(alias);
        if (normAlias) {
          terms.add(normAlias);
          pushUnique(certifiedByAliasNorm, normAlias, concept);
        }
      }
      conceptNormTerms.set(concept.id, terms);

      for (const ev of concept.evidence) {
        const lineMatch = /^L?(\d+)$/i.exec(ev.locator.trim());
        if (!lineMatch?.[1]) continue;
        const normalizedLocator = `L${Number.parseInt(lineMatch[1], 10)}`;
        pushUnique(evidenceByDocLine, `${ev.document_id}::${normalizedLocator}`, concept);
      }
    }

    const resolveCandidates = (normTarget: string): Concept[] => {
      const byName = certifiedByNameNorm.get(normTarget);
      if (byName && byName.length > 0) {
        return byName;
      }
      return certifiedByAliasNorm.get(normTarget) ?? [];
    };

    const documentsResult = new Map<string, DiscoveredDocumentResult>();
    const pendingByKey = new Map<
      string,
      {
        readonly pending_key: string;
        readonly name: string;
        readonly evidence: Evidence[];
        readonly seenEvidenceKeys: Set<string>;
      }
    >();

    for (const docInput of input.documents) {
      const { document: doc, content_markdown: markdown } = docInput;
      const cached = this.wikilinkCache.get(doc.id);
      const wikilinks =
        cached && cached.content_hash === doc.content_hash && doc.content_hash.length > 0
          ? cached.wikilinks
          : this.extractWikilinks(markdown);
      if (doc.content_hash.length > 0) {
        if (this.wikilinkCache.size >= 5000 && !this.wikilinkCache.has(doc.id)) {
          this.wikilinkCache.clear();
        }
        this.wikilinkCache.set(doc.id, { content_hash: doc.content_hash, wikilinks });
      }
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
        if (!normTarget) {
          continue;
        }
        const locator = `L${wl.line}`;

        // 1) Line-level exact binding via evidence[].locator takes highest precedence.
        const boundOnLine = (evidenceByDocLine.get(`${doc.id}::${locator}`) ?? []).filter((c) =>
          conceptNormTerms.get(c.id)?.has(normTarget),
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

        // 2) Active certified concept match(es): skip pending generation to prevent duplicate pending.
        const candidates = resolveCandidates(normTarget);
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

        // 3) Check permanent rejection fingerprint in decisions.yaml (exact doc_id + content_hash match)
        if (isRejectedConcept(input.decisions, wl.target, doc.id, doc.content_hash)) {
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

      documentsResult.set(doc.id, {
        document_id: doc.id,
        wikilinks,
        mentioned_concepts: mentionedConcepts,
        ambiguous_wikilinks: ambiguousWikilinks,
      });
    }

    const pendingConcepts: PendingConcept[] = [...pendingByKey.values()]
      .filter((bucket) => bucket.evidence.length > 0)
      .map((bucket) => ({
        pending_key: bucket.pending_key,
        name: bucket.name,
        certification: "pending" as const,
        evidence: bucket.evidence,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    return {
      documents: documentsResult,
      pendingConcepts,
    };
  }
}
