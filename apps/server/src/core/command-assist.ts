import crypto from "node:crypto";
import fs from "node:fs";
import {
  CheesesError,
  type Concept,
  type ConceptFrontmatter,
  type CreateRelationResponse,
  type DecisionEntry,
  type DedupeAcceptRequest,
  type DedupeActionKind,
  type Evidence,
  type PendingConcept,
  type Relation,
  type RelationSuggestionAcceptRequest,
  type RelationsFile,
  SPEC_VERSION,
  acyclicRelationTypeKeys,
  dedupeCandidateFingerprint,
  isCertifiedValidConcept,
} from "@cheeses/shared";
import { assertPathInSandbox } from "../boot/sandbox.js";
import { splitMarkdownFrontmatter } from "./block-patcher.js";
import type { CommandKernel } from "./command.js";
import { alignEvidencePaths } from "./evidence-paths.js";
import { parseConceptFile, serializeConceptMarkdown } from "./loader-concepts.js";
import { loadDecisionsFile, loadRelationsFile, sha256Hex } from "./loader-truth.js";
import { serializeYamlFile } from "./loader-yaml.js";
import {
  validateAcyclicRelation,
  validateRelationEndpoints,
  validateRelationTypeForSuggestion,
} from "./validator-relations.js";
import { validateRelationRationale } from "./validator.js";

/**
 * v3.0 M23 确定性去重归并、建图建议落盘与忽略留痕底层实现（在 Command 串行队列内解锁执行）。
 */
export interface DedupeMergeExecutionResult {
  readonly fingerprint: string;
  readonly applied_action: DedupeActionKind;
  readonly primary_concept?: Concept;
  readonly primary_pending?: PendingConcept;
  readonly file_sha256?: string;
  readonly ontology_version?: number;
}

export function conceptRevisionFromDedupeResult(res: DedupeMergeExecutionResult) {
  return res.primary_concept && res.file_sha256
    ? {
        conceptId: res.primary_concept.id,
        fileSha256: res.file_sha256,
        snapshot: res.primary_concept,
      }
    : null;
}

function appendUniqueStrings(
  base: readonly string[],
  excludedLower: ReadonlySet<string>,
  candidates: readonly string[],
): string[] {
  const seen = new Set(excludedLower);
  const result = [...base];
  for (const item of candidates) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

function appendUniqueEvidence(
  base: readonly Evidence[],
  additions: readonly Evidence[],
): Evidence[] {
  const result = [...base];
  for (const ev of additions) {
    const dup = result.some(
      (x) =>
        x.document_id === ev.document_id && x.locator === ev.locator && x.excerpt === ev.excerpt,
    );
    if (!dup) result.push(ev);
  }
  return result;
}

function resolvePrimaryAndSecondary(input: DedupeAcceptRequest) {
  const left = { ref_kind: input.left_ref_kind, ref_id: input.left_ref_id };
  const right = { ref_kind: input.right_ref_kind, ref_id: input.right_ref_id };
  if (left.ref_kind === "concept" && right.ref_kind === "pending") {
    return { primary: left, secondary: right };
  }
  if (left.ref_kind === "pending" && right.ref_kind === "concept") {
    return { primary: right, secondary: left };
  }
  return input.primary_side === "right"
    ? { primary: right, secondary: left }
    : { primary: left, secondary: right };
}

function buildUpdatedFrontmatter(
  concept: Concept,
  nextVersion: number,
  actorUserId: string | undefined,
  overrides: Partial<Pick<ConceptFrontmatter, "aliases" | "evidence" | "lifecycle">> = {},
): ConceptFrontmatter {
  const updatedBy = actorUserId ?? concept.updated_by_user_id ?? undefined;
  return {
    spec_version: SPEC_VERSION,
    id: concept.id,
    domain_ids: concept.domain_ids,
    name: concept.name,
    aliases: overrides.aliases ?? concept.aliases,
    summary: concept.summary,
    tags: concept.tags,
    certification: concept.certification,
    ontology_version: nextVersion,
    properties: concept.properties,
    evidence: overrides.evidence ?? concept.evidence,
    lifecycle: overrides.lifecycle ?? concept.lifecycle,
    ...(concept.created_by_user_id ? { created_by_user_id: concept.created_by_user_id } : {}),
    ...(updatedBy ? { updated_by_user_id: updatedBy } : {}),
  };
}

function readCertifiedConceptOrThrow(kernel: CommandKernel, conceptId: string, label: string) {
  const runtime = kernel.store.getConceptById(conceptId);
  if (
    !runtime ||
    !isCertifiedValidConcept(runtime.concept) ||
    runtime.concept.lifecycle !== "active"
  ) {
    throw new CheesesError(404, "NOT_FOUND", `未找到活跃的${label}，请刷新后重试。`);
  }
  const absPath = assertPathInSandbox(kernel.libraryRealDir, runtime.concept.note_path);
  if (!fs.existsSync(absPath)) {
    throw new CheesesError(404, "NOT_FOUND", `${label}文件已在磁盘上被删除。`);
  }
  const diskRaw = fs.readFileSync(absPath, "utf8");
  return { concept: runtime.concept, diskRaw, actualSha256: sha256Hex(diskRaw) };
}

function assertExpectedSha(
  actualSha256: string,
  expectedSha: string | undefined,
  notePath: string,
) {
  if (expectedSha && expectedSha !== actualSha256) {
    throw new CheesesError(
      409,
      "CONFLICT_DISK_MODIFIED",
      "目标主概念在磁盘上已被修改，已拦截去重归并以防覆盖。",
      { details: [{ file: notePath }], remediation: "请刷新后重试。" },
    );
  }
}

export async function acceptDedupeMergeImpl(
  kernel: CommandKernel,
  input: DedupeAcceptRequest,
  actorUserId?: string,
): Promise<DedupeMergeExecutionResult> {
  if (input.left_ref_kind === input.right_ref_kind && input.left_ref_id === input.right_ref_id) {
    throw new CheesesError(422, "VALIDATION_ERROR", "去重归并的两端不能指向同一个实体。");
  }
  const { primary, secondary } = resolvePrimaryAndSecondary(input);
  const fingerprint = dedupeCandidateFingerprint(primary, secondary);

  if (primary.ref_kind === "pending" && secondary.ref_kind === "pending") {
    return mergePendingPairUnlocked(kernel, primary.ref_id, secondary.ref_id, fingerprint);
  }
  if (primary.ref_kind === "concept" && secondary.ref_kind === "pending") {
    return attachPendingToConceptUnlocked(
      kernel,
      primary.ref_id,
      secondary.ref_id,
      fingerprint,
      input.expected_file_sha256,
      actorUserId,
    );
  }
  return mergeCertifiedPairUnlocked(
    kernel,
    primary.ref_id,
    secondary.ref_id,
    fingerprint,
    input.expected_file_sha256,
    actorUserId,
  );
}

async function attachPendingToConceptUnlocked(
  kernel: CommandKernel,
  conceptId: string,
  pendingKey: string,
  fingerprint: string,
  expectedFileSha256: string | undefined,
  actorUserId: string | undefined,
): Promise<DedupeMergeExecutionResult> {
  const { concept, diskRaw, actualSha256 } = readCertifiedConceptOrThrow(
    kernel,
    conceptId,
    "目标主概念",
  );
  assertExpectedSha(actualSha256, expectedFileSha256, concept.note_path);
  const pending = kernel.store.getPendingConcept(pendingKey);
  if (!pending) {
    throw new CheesesError(404, "NOT_FOUND", "待挂接的候选概念已不存在，请刷新后重试。");
  }

  const excluded = new Set([concept.name, ...concept.aliases].map((s) => s.trim().toLowerCase()));
  const nextAliases = appendUniqueStrings(concept.aliases, excluded, [
    pending.name,
    ...(pending.draft_aliases ?? []),
  ]);
  const nextEvidence = appendUniqueEvidence(concept.evidence, pending.evidence);
  const nextVersion = kernel.store.getMeta().currentOntologyVersion + 1;

  const frontmatter = buildUpdatedFrontmatter(concept, nextVersion, actorUserId, {
    aliases: nextAliases,
    // 证据路径按活文档现路径落盘（#76）：候选证据快照可能早于文档移动
    evidence: alignEvidencePaths(nextEvidence, kernel.store),
  });
  const proposedMarkdown = serializeConceptMarkdown(
    frontmatter,
    splitMarkdownFrontmatter(diskRaw).bodyRaw,
  );
  const newSha256 = await kernel.atomicWriteRel(concept.note_path, proposedMarkdown);
  await kernel.bumpAndPersistOntologyVersionUnlocked(nextVersion);
  const reparsed = parseConceptFile(proposedMarkdown, concept.note_path);
  kernel.store.setRuntimeConcept(reparsed);
  kernel.store.removePendingsWithCascade([pending.pending_key]);

  return {
    fingerprint,
    applied_action: "attach_pending_to_concept",
    primary_concept: reparsed.concept,
    file_sha256: newSha256,
    ontology_version: nextVersion,
  };
}

async function mergeCertifiedPairUnlocked(
  kernel: CommandKernel,
  primaryId: string,
  secondaryId: string,
  fingerprint: string,
  expectedFileSha256: string | undefined,
  actorUserId: string | undefined,
): Promise<DedupeMergeExecutionResult> {
  const primary = readCertifiedConceptOrThrow(kernel, primaryId, "主概念");
  const secondary = readCertifiedConceptOrThrow(kernel, secondaryId, "待归并概念");
  assertExpectedSha(primary.actualSha256, expectedFileSha256, primary.concept.note_path);

  // 剧本 23 最小语义：仅向主概念追加别名与出处（单文件写），次概念页零改动；
  // 重复对不再复现由去重扫描的「别名已包含即跳过」过滤与 decisions.yaml 留痕共同承担。
  const excluded = new Set(
    [primary.concept.name, ...primary.concept.aliases].map((s) => s.trim().toLowerCase()),
  );
  const nextAliases = appendUniqueStrings(primary.concept.aliases, excluded, [
    secondary.concept.name,
    ...secondary.concept.aliases,
  ]);
  const nextEvidence = appendUniqueEvidence(primary.concept.evidence, secondary.concept.evidence);
  const nextVersion = kernel.store.getMeta().currentOntologyVersion + 1;

  const primaryMd = serializeConceptMarkdown(
    buildUpdatedFrontmatter(primary.concept, nextVersion, actorUserId, {
      aliases: nextAliases,
      evidence: alignEvidencePaths(nextEvidence, kernel.store),
    }),
    splitMarkdownFrontmatter(primary.diskRaw).bodyRaw,
  );
  const newPrimarySha = await kernel.atomicWriteRel(primary.concept.note_path, primaryMd);
  await kernel.bumpAndPersistOntologyVersionUnlocked(nextVersion);

  const reparsedPrimary = parseConceptFile(primaryMd, primary.concept.note_path);
  kernel.store.setRuntimeConcept(reparsedPrimary);

  return {
    fingerprint,
    applied_action: "merge_certified_alias",
    primary_concept: reparsedPrimary.concept,
    file_sha256: newPrimarySha,
    ontology_version: nextVersion,
  };
}

function mergePendingPairUnlocked(
  kernel: CommandKernel,
  primaryKey: string,
  secondaryKey: string,
  fingerprint: string,
): DedupeMergeExecutionResult {
  const primary = kernel.store.getPendingConcept(primaryKey);
  const secondary = kernel.store.getPendingConcept(secondaryKey);
  if (!primary || !secondary) {
    throw new CheesesError(404, "NOT_FOUND", "待归并的候选概念已不存在，请刷新后重试。");
  }
  const excluded = new Set(
    [primary.name, ...(primary.draft_aliases ?? [])].map((s) => s.trim().toLowerCase()),
  );
  const merged: PendingConcept = {
    pending_key: primary.pending_key,
    origin: primary.origin ?? "wikilink",
    run_id: primary.run_id ?? "",
    name: primary.name,
    certification: "pending",
    draft_summary: primary.draft_summary || secondary.draft_summary || "",
    draft_key_points:
      primary.draft_key_points && primary.draft_key_points.length > 0
        ? primary.draft_key_points
        : (secondary.draft_key_points ?? []),
    draft_aliases: appendUniqueStrings(primary.draft_aliases ?? [], excluded, [
      secondary.name,
      ...(secondary.draft_aliases ?? []),
    ]),
    draft_properties: primary.draft_properties ?? {},
    evidence: appendUniqueEvidence(primary.evidence, secondary.evidence),
    owner_user_id: primary.owner_user_id ?? null,
  };
  kernel.store.removePendingsWithCascade([secondary.pending_key]);
  kernel.store.upsertPendingConcept(merged);
  return { fingerprint, applied_action: "merge_pending_pair", primary_pending: merged };
}

export async function createSuggestedRelationImpl(
  kernel: CommandKernel,
  input: RelationSuggestionAcceptRequest,
  actorUserId?: string,
): Promise<CreateRelationResponse> {
  const ontology = kernel.store.getOntology();
  validateRelationTypeForSuggestion(input.relation_type, ontology.relation_types);
  validateRelationRationale(input.rationale);

  const conceptsMap = kernel.getCurrentConcepts();
  const existingRelations = kernel.store.listRelations();
  validateRelationEndpoints(
    input.source_id,
    input.target_id,
    input.relation_type,
    conceptsMap,
    existingRelations,
  );
  validateAcyclicRelation(
    existingRelations,
    { source_id: input.source_id, target_id: input.target_id, relation_type: input.relation_type },
    acyclicRelationTypeKeys(ontology.relation_types),
  );

  const nextVersion = kernel.store.getMeta().currentOntologyVersion + 1;
  const relation: Relation = {
    id: crypto.randomUUID(),
    source_id: input.source_id,
    target_id: input.target_id,
    relation_type: input.relation_type,
    rationale: input.rationale.trim(),
    assertion_origin: "ai_confirmed",
    certification: "certified",
    evidence: [],
    lifecycle: "active",
    ontology_version: nextVersion,
    created_at: new Date().toISOString(),
    ...(actorUserId ? { created_by_user_id: actorUserId } : {}),
  };

  const loaded = loadRelationsFile(kernel.libraryRealDir);
  const updatedFile: RelationsFile = {
    spec_version: SPEC_VERSION,
    ontology_version: nextVersion,
    relations: [...(loaded.exists ? loaded.file.relations : []), relation],
  };

  await kernel.atomicWriteRel("ontology/relations.yaml", serializeYamlFile(updatedFile));
  await kernel.bumpAndPersistOntologyVersionUnlocked(nextVersion);
  kernel.store.setRuntimeRelation(relation);
  return { relation, ontology_version: nextVersion };
}

export async function recordAssistDecisionImpl(
  kernel: CommandKernel,
  entry: DecisionEntry,
): Promise<DecisionEntry> {
  const loaded = loadDecisionsFile(kernel.libraryRealDir);
  const existing = [...loaded.file.decisions];
  const duplicate = existing.find(
    (item) => item.kind === entry.kind && item.fingerprint === entry.fingerprint,
  );
  if (duplicate) return duplicate;
  existing.push(entry);
  await kernel.atomicWriteRel(
    "ontology/decisions.yaml",
    serializeYamlFile({ spec_version: SPEC_VERSION, decisions: existing }),
  );
  kernel.store.setDecisions(existing);
  return entry;
}
