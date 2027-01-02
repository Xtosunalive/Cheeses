import crypto from "node:crypto";
import {
  type ConceptWriteResponse,
  type CreateConceptRequest,
  DEFAULT_DOMAIN_ID,
} from "@cheeses/shared";
import { buildInitialConceptBody } from "./block-patcher.js";
import { generateSafeConceptNotePath } from "./command-audit.js";
import { buildNewConceptFrontmatter } from "./command-concept-lifecycle.js";
import type { CommandKernel } from "./command.js";
import { parseConceptFile, serializeConceptMarkdown } from "./loader-concepts.js";
import type { ActorFilter } from "./member-source-dirs.js";
import {
  validateAndSanitizeEvidence,
  validateConceptTagsAndAliases,
  validateDomainIdsExist,
} from "./validator-concept-inputs.js";
import {
  findDuplicateConceptMatches,
  validateConceptKnowledgeGranularity,
  validateConceptNameNotEmpty,
  validateConceptTypeKey,
  validateProperties,
} from "./validator.js";

export {
  confirmConceptImpl,
  rejectPendingConceptImpl,
} from "./command-concept-lifecycle.js";
export { updateConceptImpl } from "./command-concept-update.js";

/**
 * Concept write implementations (M4/M6 write path inside the Command serial queue).
 */
export async function createConceptImpl(
  kernel: CommandKernel,
  input: CreateConceptRequest,
  actorUserId?: string,
  actor?: ActorFilter,
): Promise<ConceptWriteResponse> {
  const domainIds = input.domain_ids?.length ? input.domain_ids : [DEFAULT_DOMAIN_ID];
  const existingConcepts = kernel.getCurrentConcepts();

  validateConceptNameNotEmpty(input.name);
  validateConceptTagsAndAliases(input.tags, input.aliases);
  validateDomainIdsExist(domainIds, kernel.store.getOntology().domains);
  const sanitizedEvidence = input.evidence?.length
    ? validateAndSanitizeEvidence(kernel.store, input.evidence, actor)
    : [];
  const duplicateWarning = findDuplicateConceptMatches({
    name: input.name,
    aliases: input.aliases,
    domainIds,
    existingConcepts: existingConcepts.values(),
  });
  validateConceptKnowledgeGranularity({
    summary: input.summary,
    key_points: input.key_points,
    requireEvidence: false,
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
    evidence: sanitizedEvidence,
    actorUserId,
  });

  const body = buildInitialConceptBody(frontmatter.name, input.key_points);
  const fullMarkdown = serializeConceptMarkdown(frontmatter, body);

  const fileSha256 = await kernel.atomicWriteRel(notePath, fullMarkdown);
  await kernel.bumpAndPersistOntologyVersionUnlocked(nextVersion);

  const parsed = parseConceptFile(fullMarkdown, notePath);
  kernel.store.setRuntimeConcept(parsed);

  return {
    concept: parsed.concept,
    file_sha256: fileSha256,
    ontology_version: nextVersion,
    ...(duplicateWarning ? { duplicate_warning: duplicateWarning } : {}),
  };
}
