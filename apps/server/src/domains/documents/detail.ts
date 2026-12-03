import fs from "node:fs";
import {
  CheesesError,
  type DocumentDetailResponse,
  type DocumentMentionedConcept,
} from "@cheeses/shared";
import { assertPathInSandbox } from "../../boot/sandbox.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { DiscovererPort } from "../discovery/index.js";
import { listValidCertifiedConcepts } from "./scanner.js";
import { extractSourceTags } from "./source-tags.js";

/**
 * `GET /api/documents/:id` read projection (contract 07 §2.2): original markdown,
 * `source_tags[]`, `wikilinks[]`, and `mentioned_concepts[]` — wikilink mentions merged
 * with certified concepts bound via explicit `evidence[]` (e.g. created via text
 * selection without modifying the source `.md` file).
 */
export function getDocumentDetailCore(
  libraryRealDir: string,
  store: ReadModelStore,
  discoverer: DiscovererPort,
  id: string,
): DocumentDetailResponse {
  const runtimeDoc = store.getDocumentById(id);
  if (!runtimeDoc) {
    throw new CheesesError(404, "NOT_FOUND", "未找到对应的原始文档。");
  }

  let contentMarkdown = runtimeDoc.content_markdown;
  if (contentMarkdown === undefined) {
    const absPath = assertPathInSandbox(libraryRealDir, runtimeDoc.document.relative_path);
    if (fs.existsSync(absPath)) {
      contentMarkdown = fs.readFileSync(absPath, "utf8");
    } else {
      contentMarkdown = "";
    }
  }

  const certifiedConcepts = listValidCertifiedConcepts(store);
  // ADR-039（AC-R1-05）：黑名单文档详情保持只读可访问（带 excluded_by_blacklist 投影），
  // 但 mentioned/pending 计算沿用「跳过黑名单」的发现结果——不做单篇发现、不产候选。
  const isBlacklisted = runtimeDoc.document.excluded_by_blacklist;
  const discovered = isBlacklisted
    ? undefined
    : discoverer
        .discover({
          documents: [{ document: runtimeDoc.document, content_markdown: contentMarkdown }],
          certifiedConcepts,
          decisions: store.getDecisions(),
        })
        .documents.get(runtimeDoc.document.id);

  const mergedMentions: DocumentMentionedConcept[] = (discovered?.mentioned_concepts ?? []).map(
    (item) => ({
      ...item,
      match_source: "wikilink" as const,
    }),
  );
  const certifiedMentionById = new Map<string, DocumentMentionedConcept>();
  for (const mention of mergedMentions) {
    if (mention.kind === "certified" && mention.id) {
      certifiedMentionById.set(mention.id, mention);
    }
  }

  // Also include certified concepts linked to this document via explicit evidence[]
  // (e.g. created via text selection in Document View without modifying the source .md file)
  for (const concept of certifiedConcepts) {
    const matchingEvidences = concept.evidence.filter(
      (ev) => ev.document_id === runtimeDoc.document.id,
    );
    if (matchingEvidences.length === 0) continue;

    const parsedLines = matchingEvidences
      .map((ev) => {
        const m = /^L?(\d+)$/i.exec(ev.locator.trim());
        return m?.[1] ? Number.parseInt(m[1], 10) : null;
      })
      .filter((n): n is number => typeof n === "number" && Number.isFinite(n) && n > 0);

    const existing = certifiedMentionById.get(concept.id);
    if (existing) {
      const lineSet = new Set<number>([...(existing.lines ?? []), ...parsedLines]);
      existing.lines = [...lineSet].sort((a, b) => a - b);
      const evLineSet = new Set<number>([...(existing.evidence_lines ?? []), ...parsedLines]);
      existing.evidence_lines = [...evLineSet].sort((a, b) => a - b);
      const targetSet = new Set<string>([
        ...(existing.matched_targets ?? []),
        concept.name,
        ...concept.aliases,
      ]);
      existing.matched_targets = [...targetSet];
    } else {
      const firstEv = matchingEvidences[0]!;
      const sortedLines = [...new Set(parsedLines)].sort((a, b) => a - b);
      const targets = [...new Set([concept.name, ...concept.aliases].filter(Boolean))];
      mergedMentions.push({
        kind: "certified",
        id: concept.id,
        name: concept.name,
        locator: firstEv.locator,
        excerpt: firstEv.excerpt,
        lines: sortedLines.length > 0 ? sortedLines : undefined,
        matched_targets: targets,
        match_source: "evidence",
        evidence_lines: sortedLines.length > 0 ? sortedLines : undefined,
      });
    }
  }

  return {
    document: runtimeDoc.document,
    content_markdown: contentMarkdown,
    wikilinks: isBlacklisted ? [] : (discovered?.wikilinks ?? runtimeDoc.wikilinks),
    mentioned_concepts: mergedMentions,
    source_tags: extractSourceTags(contentMarkdown),
  };
}
