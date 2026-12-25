import type {
  Concept,
  DecisionEntry,
  DocumentAmbiguousWikilink,
  DocumentMentionedConcept,
  PendingConcept,
  SourceDocument,
  WikilinkOccurrence,
} from "@cheeses/shared";

interface DiscoverDocumentInput {
  readonly document: SourceDocument;
  readonly content_markdown: string;
}

export interface DiscoverInput {
  readonly documents: readonly DiscoverDocumentInput[];
  readonly certifiedConcepts: readonly Concept[];
  readonly decisions: readonly DecisionEntry[];
  readonly isDocumentLinkTarget?: (sourceRelativePath: string, rawTarget: string) => boolean;
}

export interface DiscoveredDocumentResult {
  readonly document_id: string;
  readonly wikilinks: WikilinkOccurrence[];
  readonly mentioned_concepts: DocumentMentionedConcept[];
  readonly ambiguous_wikilinks: DocumentAmbiguousWikilink[];
}

export interface DiscoverOutput {
  readonly documents: Map<string, DiscoveredDocumentResult>;
  readonly pendingConcepts: PendingConcept[];
}

/**
 * Read-only discoverer boundary (docs/04 §四).
 * 0.1 implementation: RemarkWikilinkDiscoverer (Markdown AST wikilinks only).
 * 0.2/1.0 seam: Rule engine / two-stage LLM discoverer.
 *
 * Physical invariant: discoverers MUST NEVER write to disk or import `core/command`,
 * MUST NEVER auto-certify concepts, and MUST NEVER synthesize co-occurrence relations.
 */
export interface DiscovererPort {
  extractWikilinks(markdown: string): WikilinkOccurrence[];
  discover(input: DiscoverInput): DiscoverOutput;
}
