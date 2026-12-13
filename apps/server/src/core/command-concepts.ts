import crypto from "node:crypto";
import fs from "node:fs";
import {
  CheesesError,
  type ConceptFrontmatter,
  type ConceptWriteResponse,
  type ConfirmConceptRequest,
  type CreateConceptRequest,
  DEFAULT_DOMAIN_ID,
  type DecisionEntry,
  SPEC_VERSION,
  type UpdateConceptRequest,
} from "@cheeses/shared";
import { assertPathInSandbox } from "../boot/sandbox.js";
import {
  buildInitialConceptBody,
  patchConceptKeyPoints,
  splitMarkdownFrontmatter,
} from "./block-patcher.js";
import {
  authorFieldsForCreate,
  authorFieldsForUpdate,
  generateSafeConceptNotePath,
} from "./command-audit.js";
import { mergeAndApplyConceptUpdateImpl } from "./command-merge.js";
import type { CommandKernel } from "./command.js";
import { alignEvidencePathToLiveDoc, alignEvidencePaths } from "./evidence-paths.js";
import { parseConceptFile, serializeConceptMarkdown } from "./loader-concepts.js";
import { createDefaultDecisionsFile, loadDecisionsFile, sha256Hex } from "./loader-truth.js";
import { serializeYamlFile } from "./loader-yaml.js";
import { buildRejectionDecision } from "./normalize.js";
import {
  validateConceptTagsAndAliases,
  validateDomainIdsExist,
} from "./validator-concept-inputs.js";
import {
  evidenceIdentityKey,
  findDuplicateConceptMatches,
  resolveConfirmedEvidence,
  validateConceptKnowledgeGranularity,
  validateConceptNameNotEmpty,
  validateConceptTypeKey,
  validateEvidenceRemoval,
  validateProperties,
} from "./validator.js";

/**
 * Concept write implementations (M4/M6 write path inside the Command serial queue).
 * Each function runs UNLOCKED inside `enqueue` and executes the 4 write gates:
 * sandbox -> VAL validation -> pre-write sha256 (409) -> atomic write + store refresh.
 */

export async function createConceptImpl(
  kernel: CommandKernel,
  input: CreateConceptRequest,
  actorUserId?: string,
): Promise<ConceptWriteResponse> {
  const domainIds = input.domain_ids?.length ? input.domain_ids : [DEFAULT_DOMAIN_ID];
  const existingConcepts = kernel.getCurrentConcepts();

  validateConceptNameNotEmpty(input.name);
  validateConceptTagsAndAliases(input.tags, input.aliases);
  validateDomainIdsExist(domainIds, kernel.store.getOntology().domains);
  // 证据路径按活文档现路径落盘（#76）
  const sanitizedEvidence = alignEvidencePaths(input.evidence ?? [], kernel.store);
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
  // v3.0 M24（VAL-13）：非空 type 必须已注册；省略/null = 未分类放行
  validateConceptTypeKey(input.type, kernel.store.getOntology().concept_types);

  const nextVersion = kernel.store.getMeta().currentOntologyVersion + 1;
  const id = crypto.randomUUID();
  const notePath = generateSafeConceptNotePath(kernel.libraryRealDir, input.name, id);

  const frontmatter: ConceptFrontmatter = {
    spec_version: SPEC_VERSION,
    id,
    domain_ids: domainIds,
    name: input.name.trim(),
    ...(input.type ? { type: input.type.trim() } : {}),
    aliases: (input.aliases ?? []).map((a) => a.trim()).filter(Boolean),
    summary: input.summary.trim(),
    tags: (input.tags ?? []).map((t) => t.trim()).filter(Boolean),
    certification: "certified",
    ontology_version: nextVersion,
    properties: input.properties ?? {},
    evidence: sanitizedEvidence,
    lifecycle: "active",
    ...authorFieldsForCreate(actorUserId),
  };

  const body = buildInitialConceptBody(frontmatter.name, input.key_points);
  const fullMarkdown = serializeConceptMarkdown(frontmatter, body);

  // Single-file atomic write of concept page first, then ontology.yaml version update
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
  // 证据路径按活文档现路径落盘：候选证据快照可能早于文档移动（#76）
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
  // v3.0 M24（VAL-13）：非空 type 必须已注册；省略/null = 未分类放行
  validateConceptTypeKey(input.type, kernel.store.getOntology().concept_types);

  const nextVersion = kernel.store.getMeta().currentOntologyVersion + 1;
  const id = crypto.randomUUID();
  const notePath = generateSafeConceptNotePath(kernel.libraryRealDir, input.name, id);

  const frontmatter: ConceptFrontmatter = {
    spec_version: SPEC_VERSION,
    id,
    domain_ids: domainIds,
    name: input.name.trim(),
    ...(input.type ? { type: input.type.trim() } : {}),
    aliases: (input.aliases ?? []).map((a) => a.trim()).filter(Boolean),
    summary: input.summary.trim(),
    tags: (input.tags ?? []).map((t) => t.trim()).filter(Boolean),
    certification: "certified",
    ontology_version: nextVersion,
    properties: input.properties ?? {},
    evidence: confirmedEvidence,
    lifecycle: "active",
    ...authorFieldsForCreate(actorUserId),
  };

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

export async function updateConceptImpl(
  kernel: CommandKernel,
  id: string,
  input: UpdateConceptRequest,
  actorUserId?: string,
): Promise<ConceptWriteResponse> {
  const runtime = kernel.store.getConceptById(id);
  if (!runtime) {
    throw new CheesesError(404, "NOT_FOUND", "未找到概念，请刷新后重试。");
  }
  if (runtime.concept.format_status === "invalid") {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "该概念页当前处于格式异常状态，只读禁止覆盖，请先在 Obsidian 修复 YAML 语法后重扫。",
      {
        details: runtime.format_error ? [runtime.format_error] : undefined,
      },
    );
  }

  const absPath = assertPathInSandbox(kernel.libraryRealDir, runtime.concept.note_path);
  if (!fs.existsSync(absPath)) {
    throw new CheesesError(
      404,
      "NOT_FOUND",
      `概念页文件 ${runtime.concept.note_path} 已在磁盘上被删除。`,
      {
        remediation: "请点击「扫描目录」或「重建索引」同步磁盘变更。",
      },
    );
  }

  // Read current disk bytes & verify sha256 BEFORE any modification (Gate 3)
  const diskRaw = fs.readFileSync(absPath, "utf8");
  const actualSha256 = sha256Hex(diskRaw);

  // Prepare proposed patched markdown for conflict comparison (ours) or atomic write
  const existingConcepts = kernel.getCurrentConcepts();
  if (!input.name.trim()) {
    throw new CheesesError(422, "VALIDATION_ERROR", "概念名称不能为空。");
  }
  if (input.name.trim() !== runtime.concept.name) {
    validateConceptNameNotEmpty(input.name);
  }
  validateConceptTagsAndAliases(input.tags, input.aliases);
  const nextDomainIds = input.domain_ids
    ? [...new Set(input.domain_ids)]
    : runtime.concept.domain_ids;
  if (input.domain_ids) {
    validateDomainIdsExist(nextDomainIds, kernel.store.getOntology().domains);
  }
  const nextAliases =
    input.aliases !== undefined
      ? input.aliases.map((a) => a.trim()).filter(Boolean)
      : runtime.concept.aliases;
  const duplicateWarning = findDuplicateConceptMatches({
    name: input.name,
    aliases: nextAliases,
    domainIds: nextDomainIds,
    existingConcepts: existingConcepts.values(),
    excludeConceptId: id,
  });
  validateConceptKnowledgeGranularity({
    summary: input.summary,
    key_points: input.key_points,
    requireEvidence: false,
  });
  const nextProperties = input.properties ?? runtime.concept.properties;
  validateProperties(nextProperties, runtime.concept.note_path);
  // v3.0 M24（VAL-13）：type 三态——省略保留现值；null/空串清为未分类；非空须已注册
  const nextType =
    input.type === undefined ? runtime.concept.type : input.type?.trim() || undefined;
  validateConceptTypeKey(nextType, kernel.store.getOntology().concept_types);

  if (input.remove_evidence && actualSha256 === input.expected_file_sha256) {
    if (runtime.file_sha256 !== actualSha256)
      throw new CheesesError(409, "CONFLICT_DISK_MODIFIED", "概念版本尚未同步，请刷新后重试。");
    validateEvidenceRemoval(runtime.concept.evidence, input.remove_evidence);
  }
  const removeKeys = new Set((input.remove_evidence ?? []).map(evidenceIdentityKey));
  // 存量证据随保存一并保鲜（#76）：真身里的路径快照可能早于文档移动
  const liveEvidence = alignEvidencePaths(runtime.concept.evidence, kernel.store);
  const nextEvidence =
    removeKeys.size > 0
      ? liveEvidence.filter((ev) => !removeKeys.has(evidenceIdentityKey(ev)))
      : liveEvidence;
  if (input.append_evidence) {
    const candidate = alignEvidencePathToLiveDoc(input.append_evidence, kernel.store.documentsById);
    const candidateKey = evidenceIdentityKey(candidate);
    if (!nextEvidence.some((ev) => evidenceIdentityKey(ev) === candidateKey)) {
      nextEvidence.push(candidate);
    }
  }

  const nextVersion = kernel.store.getMeta().currentOntologyVersion + 1;
  const nextFrontmatter: ConceptFrontmatter = {
    spec_version: SPEC_VERSION,
    id: runtime.concept.id,
    domain_ids: nextDomainIds,
    name: input.name.trim(),
    aliases: nextAliases,
    summary: input.summary.trim(),
    tags:
      input.tags !== undefined
        ? input.tags.map((t) => t.trim()).filter(Boolean)
        : runtime.concept.tags,
    certification: "certified",
    ontology_version: nextVersion,
    properties: nextProperties,
    evidence: nextEvidence,
    lifecycle: runtime.concept.lifecycle,
    ...(nextType ? { type: nextType } : {}),
    ...authorFieldsForUpdate(
      runtime.concept.created_by_user_id,
      runtime.concept.updated_by_user_id,
      actorUserId,
    ),
  };

  const split = splitMarkdownFrontmatter(diskRaw);
  const patchedBody = patchConceptKeyPoints(split.bodyRaw, input.key_points, nextFrontmatter.name);
  const proposedMarkdown = serializeConceptMarkdown(nextFrontmatter, patchedBody);

  if (actualSha256 !== input.expected_file_sha256) {
    return mergeAndApplyConceptUpdateImpl(
      kernel,
      runtime,
      input,
      diskRaw,
      actualSha256,
      proposedMarkdown,
      actorUserId,
    );
  }

  const newSha256 = await kernel.atomicWriteRel(runtime.concept.note_path, proposedMarkdown);
  await kernel.bumpAndPersistOntologyVersionUnlocked(nextVersion);

  const reparsed = parseConceptFile(proposedMarkdown, runtime.concept.note_path);
  kernel.store.setRuntimeConcept(reparsed);

  return {
    concept: reparsed.concept,
    file_sha256: newSha256,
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
  const existing = [...file.decisions];
  const added: DecisionEntry[] = [];
  const now = new Date().toISOString();

  const seenDocHashes = new Set<string>();
  for (const ev of pending.evidence) {
    const dedupeKey = `${ev.document_id}::${ev.content_hash}`;
    if (seenDocHashes.has(dedupeKey)) {
      continue;
    }
    seenDocHashes.add(dedupeKey);

    const entry = buildRejectionDecision(pending.name, ev.document_id, ev.content_hash, now);
    const alreadyExists = existing.some(
      (e) =>
        e.kind === entry.kind &&
        e.fingerprint === entry.fingerprint &&
        e.document_id === entry.document_id &&
        e.document_hash === entry.document_hash,
    );
    if (!alreadyExists) {
      existing.push(entry);
      added.push(entry);
    }
  }

  const updatedFile = {
    spec_version: SPEC_VERSION,
    decisions: existing,
  };
  await kernel.atomicWriteRel("ontology/decisions.yaml", serializeYamlFile(updatedFile));
  kernel.store.setDecisions(existing);
  kernel.store.removePendingsWithCascade([pendingKey]);

  return { rejected: true, entries: added };
}
