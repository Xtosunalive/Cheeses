import type {
  Concept,
  DocumentAmbiguousWikilink,
  DocumentMentionedConcept,
  Evidence,
  PendingConcept,
  WikilinkOccurrence,
} from "@cheeses/shared";
import { normalizeTerm } from "@cheeses/shared";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { isRejectedConcept } from "../../core/normalize.js";
import type {
  DiscoverInput,
  DiscoverOutput,
  DiscoveredDocumentResult,
  DiscovererPort,
} from "./types.js";

const MAX_EXCERPT_CHARS = 300;
const WIKILINK_REGEX = /\[\[([^[\]\r\n|]+?)(?:\|([^[\]\r\n]+?))?\]\]/g;

interface MdastPoint {
  readonly line: number;
  readonly column: number;
  readonly offset?: number;
}

interface MdastPosition {
  readonly start: MdastPoint;
  readonly end: MdastPoint;
}

interface MdastNode {
  readonly type: string;
  readonly value?: string;
  readonly children?: readonly MdastNode[];
  readonly position?: MdastPosition;
}

function buildLineStartOffsets(text: string): number[] {
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      starts.push(i + 1);
    }
  }
  return starts;
}

function offsetToLineColumn(
  lineStarts: readonly number[],
  offset: number,
): { line: number; column: number } {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = lineStarts[mid]!;
    if (start <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const lineIndex = Math.max(0, hi);
  const lineStart = lineStarts[lineIndex] ?? 0;
  return {
    line: lineIndex + 1,
    column: offset - lineStart + 1,
  };
}

function formatExcerpt(lineText: string): string {
  const trimmed = lineText.trim();
  const chars = Array.from(trimmed);
  if (chars.length <= MAX_EXCERPT_CHARS) {
    return trimmed;
  }
  return `${chars.slice(0, MAX_EXCERPT_CHARS - 1).join("")}…`;
}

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

  extractWikilinks(markdown: string): WikilinkOccurrence[] {
    if (!markdown || !markdown.includes("[[")) {
      return [];
    }

    const root = this.parser.parse(markdown) as unknown as MdastNode;
    const rawLines = markdown.split(/\r?\n/);
    const lineStarts = buildLineStartOffsets(markdown);
    const occurrences: WikilinkOccurrence[] = [];

    const visitNode = (node: MdastNode): void => {
      // Strictly ignore fenced/indented code blocks and inline code spans
      if (node.type === "code" || node.type === "inlineCode") {
        return;
      }

      if (node.type === "text" && typeof node.value === "string" && node.value.includes("[[")) {
        const textValue = node.value;
        const pos = node.position;
        const nodeStartOffset = pos?.start.offset;
        const nodeEndOffset = pos?.end.offset;
        const rawSlice =
          nodeStartOffset !== undefined && nodeEndOffset !== undefined
            ? markdown.slice(nodeStartOffset, nodeEndOffset)
            : undefined;
        let rawSearchCursor = 0;

        WIKILINK_REGEX.lastIndex = 0;
        let match = WIKILINK_REGEX.exec(textValue);
        while (match !== null) {
          const rawMatch = match[0];
          const rawTarget = match[1]?.trim() ?? "";
          const rawAlias = match[2]?.trim();

          if (rawTarget.length > 0) {
            let startOffset: number | undefined;
            let endOffset: number | undefined;
            let line: number;
            let column: number | undefined;

            if (rawSlice !== undefined && nodeStartOffset !== undefined) {
              const foundIdx = rawSlice.indexOf(rawMatch, rawSearchCursor);
              if (foundIdx !== -1) {
                startOffset = nodeStartOffset + foundIdx;
                endOffset = startOffset + rawMatch.length;
                rawSearchCursor = foundIdx + rawMatch.length;
                const loc = offsetToLineColumn(lineStarts, startOffset);
                line = loc.line;
                column = loc.column;
              } else {
                const fallback = this.computeFallbackLocation(textValue, match.index, pos);
                line = fallback.line;
                column = fallback.column;
              }
            } else {
              const fallback = this.computeFallbackLocation(textValue, match.index, pos);
              line = fallback.line;
              column = fallback.column;
            }

            const lineText = rawLines[line - 1] ?? textValue;
            occurrences.push({
              raw: rawMatch,
              target: rawTarget,
              ...(rawAlias && rawAlias.length > 0 ? { alias: rawAlias } : {}),
              line,
              ...(column !== undefined ? { column } : {}),
              ...(startOffset !== undefined ? { start_offset: startOffset } : {}),
              ...(endOffset !== undefined ? { end_offset: endOffset } : {}),
              excerpt: formatExcerpt(lineText),
            });
          }

          match = WIKILINK_REGEX.exec(textValue);
        }
        return;
      }

      if (node.children) {
        for (const child of node.children) {
          visitNode(child);
        }
      }
    };

    visitNode(root);
    return occurrences;
  }

  private computeFallbackLocation(
    textValue: string,
    matchIndex: number,
    pos?: MdastPosition,
  ): { line: number; column: number } {
    const baseLine = pos?.start.line ?? 1;
    const baseCol = pos?.start.column ?? 1;
    const prefix = textValue.slice(0, matchIndex);
    const lastNewline = prefix.lastIndexOf("\n");
    if (lastNewline === -1) {
      return { line: baseLine, column: baseCol + matchIndex };
    }
    const newlineCount = (prefix.match(/\n/g) ?? []).length;
    return {
      line: baseLine + newlineCount,
      column: matchIndex - lastNewline,
    };
  }

  discover(input: DiscoverInput): DiscoverOutput {
    // M6 (ADR-038 / AC-R3-01): Build multi-concept lookup tables so homonymous active
    // certified concepts (e.g. two `token` concepts) never overwrite each other.
    const validCertified = input.certifiedConcepts.filter(
      (c) =>
        c.certification === "certified" && c.format_status === "valid" && c.lifecycle === "active",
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
      const wikilinks = this.extractWikilinks(markdown);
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
