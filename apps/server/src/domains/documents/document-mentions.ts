import type {
  Concept,
  DocumentLineBinding,
  DocumentMentionedConcept,
  Evidence,
  IgnorePathEntry,
  PendingConcept,
  SourceDocument,
} from "@cheeses/shared";
import { isBlacklistedRelPath, isPendingEvidenceQuarantined } from "../../core/ignore-paths.js";
import { type ActorFilter, canActorSeeAuthor } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { evaluateEvidenceWithCache } from "../ontology/index.js";

/**
 * 文档概念提及与按行精确绑定纯投影（从 `domains/documents/detail.ts` 拆出，v3.14 接入读时内容寻址）。
 */
function parseLocatorLine(locator: string): number | null {
  const m = /^L?(\d+)$/i.exec(locator.trim());
  if (!m?.[1]) return null;
  const parsed = Number.parseInt(m[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

type LineBindingAdder = (lineNo: number, binding: DocumentLineBinding) => void;

interface MentionResolutionContext {
  readonly documentId: string;
  readonly store?: ReadModelStore;
  readonly actor?: ActorFilter;
  readonly contentMarkdown?: string;
  readonly lineCache: Map<string, readonly string[] | null>;
}

function resolveMentionEvidenceLocator(ev: Evidence, ctx: MentionResolutionContext): string {
  const { store, actor, contentMarkdown, lineCache } = ctx;
  if (!store) return ev.locator;
  const ignorePaths = store.getOntology().ignore_paths ?? [];
  if (isBlacklistedRelPath(ev.relative_path, ignorePaths)) {
    return ev.locator;
  }
  const runtimeDoc = store.getDocumentById(ev.document_id);
  if (!runtimeDoc || runtimeDoc.document.mount_status !== "mounted") {
    return ev.locator;
  }
  const excluded =
    runtimeDoc.document.excluded_by_blacklist ||
    isBlacklistedRelPath(runtimeDoc.document.relative_path, ignorePaths);
  if (excluded || !canActorSeeAuthor(actor, runtimeDoc.document.author_user_id)) {
    return ev.locator;
  }
  const effectiveDoc =
    typeof runtimeDoc.content_markdown === "string" || typeof contentMarkdown !== "string"
      ? runtimeDoc
      : { ...runtimeDoc, content_markdown: contentMarkdown };
  return (
    evaluateEvidenceWithCache(store, ev, effectiveDoc, lineCache).resolvedLocator ?? ev.locator
  );
}

function appendCertifiedEvidenceMentions(input: {
  readonly certifiedConcepts: readonly Concept[];
  readonly ctx: MentionResolutionContext;
  readonly mergedMentions: DocumentMentionedConcept[];
  readonly certifiedMentionById: Map<string, DocumentMentionedConcept>;
  readonly addLineBinding: LineBindingAdder;
}): void {
  const { certifiedConcepts, ctx, mergedMentions, certifiedMentionById, addLineBinding } = input;
  for (const concept of certifiedConcepts) {
    const matchingEvidences = concept.evidence.filter((ev) => ev.document_id === ctx.documentId);
    if (matchingEvidences.length === 0) continue;

    const resolvedEvidences = matchingEvidences.map((ev) => ({
      ev,
      resolvedLocator: resolveMentionEvidenceLocator(ev, ctx),
    }));
    const parsedLines = resolvedEvidences
      .map((item) => parseLocatorLine(item.resolvedLocator))
      .filter((n): n is number => n !== null);
    const targets = [...new Set([concept.name, ...concept.aliases].filter(Boolean))];

    for (const lineNo of parsedLines) {
      addLineBinding(lineNo, {
        kind: "certified",
        concept_id: concept.id,
        name: concept.name,
        summary: concept.summary,
        match_source: "evidence",
        matched_terms: targets,
      });
    }

    const existing = certifiedMentionById.get(concept.id);
    if (existing) {
      const lineSet = new Set<number>([...(existing.lines ?? []), ...parsedLines]);
      existing.lines = [...lineSet].sort((a, b) => a - b);
      const evLineSet = new Set<number>([...(existing.evidence_lines ?? []), ...parsedLines]);
      existing.evidence_lines = [...evLineSet].sort((a, b) => a - b);
      const targetSet = new Set<string>([...(existing.matched_targets ?? []), ...targets]);
      existing.matched_targets = [...targetSet];
      if (!existing.summary) {
        existing.summary = concept.summary;
      }
      continue;
    }

    const firstResolved = resolvedEvidences[0]!;
    const sortedLines = [...new Set(parsedLines)].sort((a, b) => a - b);
    const added: DocumentMentionedConcept = {
      kind: "certified",
      id: concept.id,
      name: concept.name,
      summary: concept.summary,
      locator: firstResolved.resolvedLocator,
      excerpt: firstResolved.ev.excerpt,
      lines: sortedLines.length > 0 ? sortedLines : undefined,
      matched_targets: targets,
      match_source: "evidence",
      evidence_lines: sortedLines.length > 0 ? sortedLines : undefined,
      created_by_user_id: concept.created_by_user_id ?? null,
    };
    mergedMentions.push(added);
    certifiedMentionById.set(concept.id, added);
  }
}

function appendPendingEvidenceMentions(input: {
  readonly pendingConcepts: readonly PendingConcept[];
  readonly ignorePaths: readonly IgnorePathEntry[];
  readonly resolveDoc: (docId: string) => Pick<SourceDocument, "relative_path"> | undefined;
  readonly ctx: MentionResolutionContext;
  readonly mergedMentions: DocumentMentionedConcept[];
  readonly pendingMentionByKey: Map<string, DocumentMentionedConcept>;
  readonly addLineBinding: LineBindingAdder;
}): void {
  const {
    pendingConcepts,
    ignorePaths,
    resolveDoc,
    ctx,
    mergedMentions,
    pendingMentionByKey,
    addLineBinding,
  } = input;
  for (const pending of pendingConcepts) {
    if (isPendingEvidenceQuarantined(pending.evidence, ignorePaths, resolveDoc)) {
      continue;
    }
    const matchingEvidences = pending.evidence.filter((ev) => ev.document_id === ctx.documentId);
    if (matchingEvidences.length === 0) continue;

    const resolvedEvidences = matchingEvidences.map((ev) => ({
      ev,
      resolvedLocator: resolveMentionEvidenceLocator(ev, ctx),
    }));
    const parsedLines = resolvedEvidences
      .map((item) => parseLocatorLine(item.resolvedLocator))
      .filter((n): n is number => n !== null);
    const targets = [...new Set([pending.name, ...(pending.draft_aliases ?? [])].filter(Boolean))];

    const existing = pendingMentionByKey.get(pending.pending_key);
    if (existing) {
      const lineSet = new Set<number>([...(existing.lines ?? []), ...parsedLines]);
      existing.lines = [...lineSet].sort((a, b) => a - b);
      const evLineSet = new Set<number>([...(existing.evidence_lines ?? []), ...parsedLines]);
      existing.evidence_lines = [...evLineSet].sort((a, b) => a - b);
      const targetSet = new Set<string>([...(existing.matched_targets ?? []), ...targets]);
      existing.matched_targets = [...targetSet];
      if (!existing.summary && pending.draft_summary) {
        existing.summary = pending.draft_summary;
      }
      continue;
    }

    const firstResolved = resolvedEvidences[0]!;
    const sortedLines = [...new Set(parsedLines)].sort((a, b) => a - b);
    const added: DocumentMentionedConcept = {
      kind: "pending",
      pending_key: pending.pending_key,
      name: pending.name,
      ...(pending.draft_summary ? { summary: pending.draft_summary } : {}),
      locator: firstResolved.resolvedLocator,
      excerpt: firstResolved.ev.excerpt,
      lines: sortedLines.length > 0 ? sortedLines : undefined,
      matched_targets: targets,
      match_source: "evidence",
      evidence_lines: sortedLines.length > 0 ? sortedLines : undefined,
      created_by_user_id: null,
    };
    mergedMentions.push(added);
    pendingMentionByKey.set(pending.pending_key, added);

    for (const lineNo of sortedLines) {
      addLineBinding(lineNo, {
        kind: "pending",
        pending_key: pending.pending_key,
        name: pending.name,
        ...(pending.draft_summary ? { summary: pending.draft_summary } : {}),
        match_source: "evidence",
        matched_terms: targets,
      });
    }
  }
}

export function buildDocumentMentionsProjection(input: {
  readonly documentId: string;
  readonly discoveredMentions: readonly DocumentMentionedConcept[];
  readonly certifiedConcepts: readonly Concept[];
  readonly pendingConcepts: readonly PendingConcept[];
  readonly ignorePaths: readonly IgnorePathEntry[];
  readonly resolveDoc: (docId: string) => Pick<SourceDocument, "relative_path"> | undefined;
  readonly store?: ReadModelStore;
  readonly actor?: ActorFilter;
  readonly contentMarkdown?: string;
}): {
  readonly mentioned_concepts: DocumentMentionedConcept[];
  readonly line_bindings: Record<string, DocumentLineBinding[]>;
} {
  const {
    documentId,
    discoveredMentions,
    certifiedConcepts,
    pendingConcepts,
    ignorePaths,
    resolveDoc,
    store,
    actor,
    contentMarkdown,
  } = input;

  const certifiedCreatorById = new Map(
    certifiedConcepts.map((concept) => [concept.id, concept.created_by_user_id ?? null] as const),
  );
  const mergedMentions: DocumentMentionedConcept[] = discoveredMentions.map((item) => ({
    ...item,
    match_source: "wikilink" as const,
    created_by_user_id:
      item.kind === "certified" && item.id ? (certifiedCreatorById.get(item.id) ?? null) : null,
  }));
  const certifiedMentionById = new Map<string, DocumentMentionedConcept>();
  const pendingMentionByKey = new Map<string, DocumentMentionedConcept>();
  for (const mention of mergedMentions) {
    if (mention.kind === "certified" && mention.id) certifiedMentionById.set(mention.id, mention);
    if (mention.kind === "pending" && mention.pending_key) {
      pendingMentionByKey.set(mention.pending_key, mention);
    }
  }

  const lineBindings: Record<string, DocumentLineBinding[]> = {};
  const addLineBinding: LineBindingAdder = (lineNo, binding) => {
    const key = `L${lineNo}`;
    let list = lineBindings[key];
    if (!list) {
      list = [];
      lineBindings[key] = list;
    }
    const entityId =
      binding.kind === "certified"
        ? `certified::${binding.concept_id ?? ""}`
        : `pending::${binding.pending_key ?? ""}`;
    const existing = list.find((item) => {
      const itemId =
        item.kind === "certified"
          ? `certified::${item.concept_id ?? ""}`
          : `pending::${item.pending_key ?? ""}`;
      return itemId === entityId;
    });
    if (existing) {
      existing.matched_terms = [...new Set([...existing.matched_terms, ...binding.matched_terms])];
      if (binding.match_source === "evidence") {
        existing.match_source = "evidence";
      }
      return;
    }
    list.push(binding);
  };

  const ctx: MentionResolutionContext = {
    documentId,
    store,
    actor,
    contentMarkdown,
    lineCache: new Map(),
  };

  appendCertifiedEvidenceMentions({
    certifiedConcepts,
    ctx,
    mergedMentions,
    certifiedMentionById,
    addLineBinding,
  });

  for (const mention of discoveredMentions) {
    const lines = mention.lines ?? [];
    const fallbackLine = parseLocatorLine(mention.locator);
    const allLines = lines.length > 0 ? lines : fallbackLine ? [fallbackLine] : [];
    const terms =
      mention.matched_targets && mention.matched_targets.length > 0
        ? mention.matched_targets
        : [mention.name];
    for (const lineNo of allLines) {
      addLineBinding(lineNo, {
        kind: mention.kind,
        ...(mention.id ? { concept_id: mention.id } : {}),
        ...(mention.pending_key ? { pending_key: mention.pending_key } : {}),
        name: mention.name,
        ...(mention.summary ? { summary: mention.summary } : {}),
        match_source: "wikilink",
        matched_terms: terms,
      });
    }
  }

  appendPendingEvidenceMentions({
    pendingConcepts,
    ignorePaths,
    resolveDoc,
    ctx,
    mergedMentions,
    pendingMentionByKey,
    addLineBinding,
  });

  return { mentioned_concepts: mergedMentions, line_bindings: lineBindings };
}
