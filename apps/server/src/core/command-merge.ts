import {
  CheesesError,
  type Concept,
  type ConceptFrontmatter,
  type ConceptWriteResponse,
  SPEC_VERSION,
  type UpdateConceptRequest,
} from "@cheeses/shared";
import { patchConceptKeyPoints, splitMarkdownFrontmatter } from "./block-patcher.js";
import { insertActivityEvent } from "./collab-sqlite-ops.js";
import { authorFieldsForUpdate } from "./command-audit.js";
import type { CommandKernel } from "./command.js";
import { alignEvidencePaths } from "./evidence-paths.js";
import { parseConceptFile, serializeConceptMarkdown } from "./loader-concepts.js";
import { mergeConceptThreeWay } from "./merge.js";
import {
  findDuplicateConceptMatches,
  validateConceptKnowledgeGranularity,
  validateConceptNameNotEmpty,
  validateConceptTypeKey,
  validateEvidenceRemoval,
  validateProperties,
} from "./validator.js";

function parseSnapshotConcept(jsonStr: string): Concept | null {
  try {
    const parsed: unknown = JSON.parse(jsonStr);
    if (typeof parsed === "object" && parsed !== null && "id" in parsed && "name" in parsed) {
      return parsed as Concept;
    }
    return null;
  } catch {
    return null;
  }
}

export async function mergeAndApplyConceptUpdateImpl(
  kernel: CommandKernel,
  runtime: NonNullable<ReturnType<CommandKernel["store"]["getConceptById"]>>,
  input: UpdateConceptRequest,
  diskRaw: string,
  actualSha256: string,
  proposedMarkdown: string,
  actorUserId?: string,
): Promise<ConceptWriteResponse> {
  const conflictPayload = {
    ours: proposedMarkdown,
    theirs: diskRaw,
    latest_file_sha256: actualSha256,
  };

  const currentRevisionJson = kernel.collab?.getConceptRevisionBySha(
    runtime.concept.id,
    actualSha256,
  );
  if (!currentRevisionJson) {
    throw new CheesesError(
      409,
      "CONFLICT_DISK_MODIFIED",
      "概念页在磁盘上已被外部修改，已拦截保存以防覆盖手改内容。",
      {
        details: [{ file: runtime.concept.note_path }],
        conflict: conflictPayload,
        remediation: "请重新加载磁盘最新版本后重试。",
      },
    );
  }

  const baseRevisionJson = kernel.collab?.getConceptRevisionBySha(
    runtime.concept.id,
    input.expected_file_sha256,
  );
  const baseConcept = baseRevisionJson ? parseSnapshotConcept(baseRevisionJson) : null;
  if (!baseConcept) {
    throw new CheesesError(
      409,
      "CONFLICT_DISK_MODIFIED",
      "概念基准版本快照已超出保留窗口或不存在，无法自动合并。",
      {
        details: [
          {
            file: runtime.concept.note_path,
            field: "expected_file_sha256",
            rule: "BASE_SNAPSHOT_MISSING",
            message: "基线快照缺失或超出 20 版本窗口",
          },
        ],
        conflict: conflictPayload,
        remediation: "请刷新最新版本，或一键转为变更提案交由维护者审阅。",
      },
    );
  }

  const currentParsed = parseConceptFile(diskRaw, runtime.concept.note_path);
  validateEvidenceRemoval(
    currentParsed.concept.evidence,
    input.remove_evidence,
    baseConcept.evidence,
  );
  const mergeResult = mergeConceptThreeWay(baseConcept, currentParsed.concept, input);
  if (mergeResult.conflict) {
    throw new CheesesError(
      409,
      "MERGE_CONFLICT",
      `多人同时修改了字段（${mergeResult.conflict_fields.join("、")}），已拦截保存以防覆盖。`,
      {
        details: mergeResult.conflict_fields.map((field) => ({
          file: runtime.concept.note_path,
          field,
          rule: "MERGE_CONFLICT",
          message: "双方同时修改了该字段",
        })),
        conflict: conflictPayload,
        remediation: "请查看冲突字段，或一键转为变更提案交由域维护者审批。",
      },
    );
  }

  const merged = mergeResult.merged;
  validateConceptNameNotEmpty(merged.name);
  // v3.0 M24（VAL-13）：合并结果若携带非空 type，同样必须已注册（省略 = 未分类放行）
  validateConceptTypeKey(merged.type, kernel.store.getOntology().concept_types);
  validateConceptKnowledgeGranularity({
    summary: merged.summary,
    key_points: merged.key_points,
    requireEvidence: false,
  });
  validateProperties(merged.properties, runtime.concept.note_path);

  const duplicateWarning = findDuplicateConceptMatches({
    name: merged.name,
    aliases: merged.aliases,
    domainIds: merged.domain_ids,
    existingConcepts: kernel.getCurrentConcepts().values(),
    excludeConceptId: runtime.concept.id,
  });

  const nextVersion = kernel.store.getMeta().currentOntologyVersion + 1;
  const nextFrontmatter: ConceptFrontmatter = {
    spec_version: SPEC_VERSION,
    id: merged.id,
    domain_ids: merged.domain_ids,
    name: merged.name,
    ...(merged.type ? { type: merged.type } : {}),
    aliases: merged.aliases,
    summary: merged.summary,
    tags: merged.tags,
    certification: "certified",
    ontology_version: nextVersion,
    properties: merged.properties,
    // 证据路径按活文档现路径落盘（#76）
    evidence: alignEvidencePaths(merged.evidence, kernel.store),
    lifecycle: merged.lifecycle,
    ...authorFieldsForUpdate(
      currentParsed.concept.created_by_user_id,
      currentParsed.concept.updated_by_user_id,
      actorUserId,
    ),
  };

  const split = splitMarkdownFrontmatter(diskRaw);
  const patchedBody = patchConceptKeyPoints(split.bodyRaw, merged.key_points, nextFrontmatter.name);
  const mergedMarkdown = serializeConceptMarkdown(nextFrontmatter, patchedBody);

  const newSha256 = await kernel.atomicWriteRel(runtime.concept.note_path, mergedMarkdown);
  await kernel.bumpAndPersistOntologyVersionUnlocked(nextVersion);

  const reparsed = parseConceptFile(mergedMarkdown, runtime.concept.note_path);
  kernel.store.setRuntimeConcept(reparsed);
  if (kernel.collab) {
    insertActivityEvent(kernel.collab, {
      targetKind: "concept",
      targetId: reparsed.concept.id,
      actorUserId: actorUserId ?? "local-owner",
      eventType: "concept.merged",
      summary: "3-Way 自动合并概念变更",
      payloadJson: JSON.stringify({
        file_sha256: newSha256,
        merged_fields: mergeResult.merged_fields,
      }),
      createdAt: new Date().toISOString(),
    });
  }

  return {
    concept: reparsed.concept,
    file_sha256: newSha256,
    ontology_version: nextVersion,
    ...(duplicateWarning ? { duplicate_warning: duplicateWarning } : {}),
  };
}
