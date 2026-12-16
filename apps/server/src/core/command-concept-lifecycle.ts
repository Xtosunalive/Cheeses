import crypto from "node:crypto";
import {
  CheesesError,
  type ConceptFrontmatter,
  type ConceptWriteResponse,
  type ConfirmConceptRequest,
  DEFAULT_DOMAIN_ID,
  type DecisionEntry,
  type PendingConcept,
  SPEC_VERSION,
} from "@cheeses/shared";
import { buildInitialConceptBody } from "./block-patcher.js";
import { authorFieldsForCreate, generateSafeConceptNotePath } from "./command-audit.js";
import type { CommandKernel } from "./command.js";
import { alignEvidencePaths } from "./evidence-paths.js";
import { parseConceptFile, serializeConceptMarkdown } from "./loader-concepts.js";
import { createDefaultDecisionsFile, loadDecisionsFile } from "./loader-truth.js";
import { serializeYamlFile } from "./loader-yaml.js";
import { buildRejectionDecision } from "./normalize.js";
import {
  validateConceptTagsAndAliases,
  validateDomainIdsExist,
} from "./validator-concept-inputs.js";
import {
  findDuplicateConceptMatches,
  resolveConfirmedEvidence,
  validateConceptKnowledgeGranularity,
  validateConceptNameNotEmpty,
  validateConceptTypeKey,
  validateProperties,
} from "./validator.js";

/** 纯函数：构造新认证概念 Frontmatter（create 与 confirm 共用，零 DB/scan）。 */
export function buildNewConceptFrontmatter(input: {
  readonly id: string;
  readonly domainIds: string[];
  readonly name: string;
  readonly type?: string | null;
  readonly aliases?: readonly string[];
  readonly summary: string;
  readonly tags?: readonly string[];
  readonly ontologyVersion: number;
  readonly properties?: Record<string, string | number | boolean>;
  readonly evidence: ConceptFrontmatter["evidence"];
  readonly actorUserId?: string;
}): ConceptFrontmatter {
  return {
    spec_version: SPEC_VERSION,
    id: input.id,
    domain_ids: input.domainIds,
    name: input.name.trim(),
    ...(input.type ? { type: input.type.trim() } : {}),
    aliases: (input.aliases ?? []).map((a) => a.trim()).filter(Boolean),
    summary: input.summary.trim(),
    tags: (input.tags ?? []).map((t) => t.trim()).filter(Boolean),
    certification: "certified",
    ontology_version: input.ontologyVersion,
    properties: input.properties ?? {},
    evidence: input.evidence,
    lifecycle: "active",
    ...authorFieldsForCreate(input.actorUserId),
  };
}

/** 纯函数：为待确认概念的去重证据生成拒绝决策条目。 */
export function collectNewRejectionDecisions(input: {
  readonly pendingName: string;
  readonly evidence: PendingConcept["evidence"];
  readonly existingDecisions: readonly DecisionEntry[];
  readonly now: string;
}): { readonly nextDecisions: DecisionEntry[]; readonly added: DecisionEntry[] } {
  const nextDecisions = [...input.existingDecisions];
  const added: DecisionEntry[] = [];
  const seenDocHashes = new Set<string>();
  for (const ev of input.evidence) {
    const dedupeKey = `${ev.document_id}::${ev.content_hash}`;
    if (seenDocHashes.has(dedupeKey)) continue;
    seenDocHashes.add(dedupeKey);

    const entry = buildRejectionDecision(
      input.pendingName,
      ev.document_id,
      ev.content_hash,
      input.now,
    );
    const alreadyExists = nextDecisions.some(
      (e) =>
        e.kind === entry.kind &&
        e.fingerprint === entry.fingerprint &&
        e.document_id === entry.document_id &&
        e.document_hash === entry.document_hash,
    );
    if (!alreadyExists) {
      nextDecisions.push(entry);
      added.push(entry);
    }
  }
  return { nextDecisions, added };
}

export async function confirmConceptImpl(
  kernel: CommandKernel,
  input: ConfirmConceptRequest,
  actorUserId?: string,
): Promise<ConceptWriteResponse> {
  const pending = kernel.store.getPendingConcept(input.pending_key);
  if (!pending) {
    throw new CheesesError(404, "NOT_FOUND", "未找到待确认概念候选，请刷新后重试。", {
      details: [{ field: "pending_key", message: "待确认项不存在或已处理" }],
      remediation: "请先刷新页面或重新扫描目录。",
    });
  }

  const domainIds = input.domain_ids?.length ? input.domain_ids : [DEFAULT_DOMAIN_ID];
  const existingConcepts = kernel.getCurrentConcepts();

  validateConceptNameNotEmpty(input.name);
  validateConceptTagsAndAliases(input.tags, input.aliases);
  validateDomainIdsExist(domainIds, kernel.store.getOntology().domains);
  const duplicateWarning = findDuplicateConceptMatches({
    name: input.name,
    aliases: input.aliases,
    domainIds,
    existingConcepts: existingConcepts.values(),
  });
  const confirmedEvidence = alignEvidencePaths(
    resolveConfirmedEvidence(pending.evidence, input.evidence),
    kernel.store,
  );
  validateConceptKnowledgeGranularity({
    summary: input.summary,
    key_points: input.key_points,
    requireEvidence: true,
    evidence: confirmedEvidence,
  });
  validateProperties(input.properties ?? {});
  validateConceptTypeKey(input.type, kernel.store.getOntology().concept_types);

  const nextVersion = kernel.store.getMeta().currentOntologyVersion + 1;
  const id = crypto.randomUUID();
  const notePath = generateSafeConceptNotePath(kernel.libraryRealDir, input.name, id);
  const frontmatter = buildNewConceptFrontmatter({
    id,
    domainIds,
    name: input.name,
    type: input.type,
    aliases: input.aliases,
    summary: input.summary,
    tags: input.tags,
    ontologyVersion: nextVersion,
    properties: input.properties,
    evidence: confirmedEvidence,
    actorUserId,
  });

  const body = buildInitialConceptBody(frontmatter.name, input.key_points);
  const fullMarkdown = serializeConceptMarkdown(frontmatter, body);

  const fileSha256 = await kernel.atomicWriteRel(notePath, fullMarkdown);
  await kernel.bumpAndPersistOntologyVersionUnlocked(nextVersion);

  const parsed = parseConceptFile(fullMarkdown, notePath);
  kernel.store.setRuntimeConcept(parsed);
  kernel.store.promotePendingEndpoint?.(input.pending_key, parsed.concept.id, parsed.concept.name);
  kernel.store.removePendingConcept(input.pending_key);

  return {
    concept: parsed.concept,
    file_sha256: fileSha256,
    ontology_version: nextVersion,
    ...(duplicateWarning ? { duplicate_warning: duplicateWarning } : {}),
  };
}

export async function rejectPendingConceptImpl(
  kernel: CommandKernel,
  pendingKey: string,
): Promise<{ rejected: true; entries: DecisionEntry[] }> {
  const pending = kernel.store.getPendingConcept(pendingKey);
  if (!pending) {
    throw new CheesesError(404, "NOT_FOUND", "未找到待确认概念候选，请刷新后重试。");
  }

  const loaded = loadDecisionsFile(kernel.libraryRealDir);
  const file = loaded.exists ? loaded.file : createDefaultDecisionsFile();
  const { nextDecisions, added } = collectNewRejectionDecisions({
    pendingName: pending.name,
    evidence: pending.evidence,
    existingDecisions: file.decisions,
    now: new Date().toISOString(),
  });

  await kernel.atomicWriteRel(
    "ontology/decisions.yaml",
    serializeYamlFile({ spec_version: SPEC_VERSION, decisions: nextDecisions }),
  );
  kernel.store.setDecisions(nextDecisions);
  kernel.store.removePendingsWithCascade([pendingKey]);

  return { rejected: true, entries: added };
}
