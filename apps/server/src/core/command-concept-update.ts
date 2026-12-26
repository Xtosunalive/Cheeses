import fs from "node:fs";
import {
  CheesesError,
  type ConceptFrontmatter,
  type ConceptWriteResponse,
  type Evidence,
  SPEC_VERSION,
  type UpdateConceptRequest,
} from "@cheeses/shared";
import { assertPathInSandbox } from "../boot/sandbox.js";
import { patchConceptKeyPoints, splitMarkdownFrontmatter } from "./block-patcher.js";
import { authorFieldsForUpdate } from "./command-audit.js";
import { mergeAndApplyConceptUpdateImpl } from "./command-merge.js";
import type { CommandKernel } from "./command.js";
import { alignEvidencePathToLiveDoc, alignEvidencePaths } from "./evidence-paths.js";
import { parseConceptFile, serializeConceptMarkdown } from "./loader-concepts.js";
import { sha256Hex } from "./loader-truth.js";
import {
  validateConceptTagsAndAliases,
  validateDomainIdsExist,
} from "./validator-concept-inputs.js";
import {
  evidenceIdentityKey,
  findDuplicateConceptMatches,
  validateConceptKnowledgeGranularity,
  validateConceptNameNotEmpty,
  validateConceptTypeKey,
  validateEvidenceRemoval,
  validateProperties,
} from "./validator.js";

export async function updateConceptImpl(
  kernel: CommandKernel,
  id: string,
  input: UpdateConceptRequest,
  actorUserId?: string,
  replaceEvidence?: readonly Evidence[],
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
  const nextType =
    input.type === undefined ? runtime.concept.type : input.type?.trim() || undefined;
  validateConceptTypeKey(nextType, kernel.store.getOntology().concept_types);

  let nextEvidence: Evidence[];
  if (replaceEvidence) {
    nextEvidence = [...replaceEvidence];
  } else {
    if (input.remove_evidence && actualSha256 === input.expected_file_sha256) {
      if (runtime.file_sha256 !== actualSha256)
        throw new CheesesError(409, "CONFLICT_DISK_MODIFIED", "概念版本尚未同步，请刷新后重试。");
      validateEvidenceRemoval(runtime.concept.evidence, input.remove_evidence);
    }
    const removeKeys = new Set((input.remove_evidence ?? []).map(evidenceIdentityKey));
    const liveEvidence = alignEvidencePaths(runtime.concept.evidence, kernel.store);
    nextEvidence =
      removeKeys.size > 0
        ? liveEvidence.filter((ev) => !removeKeys.has(evidenceIdentityKey(ev)))
        : liveEvidence;
    if (input.append_evidence) {
      const candidate = alignEvidencePathToLiveDoc(
        input.append_evidence,
        kernel.store.documentsById,
      );
      const candidateKey = evidenceIdentityKey(candidate);
      if (!nextEvidence.some((ev) => evidenceIdentityKey(ev) === candidateKey)) {
        nextEvidence.push(candidate);
      }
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
    if (replaceEvidence !== undefined) {
      throw new CheesesError(
        409,
        "CONFLICT_DISK_MODIFIED",
        "概念文件已被其他修改更新，请刷新后再同步引用。",
      );
    }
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
