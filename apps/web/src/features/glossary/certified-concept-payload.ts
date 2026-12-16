import type { ApiClientError, apiClient } from "@/lib/api-client";
import type { ConceptDetailResponse } from "@cheeses/shared";
import { type ConceptEditFormValues, conceptEditFormValuesToRows } from "./ConceptDetailEditForm";
import { type ConflictProposalContext, extractConflictFields } from "./ConflictDialog";
import { validateAndBuildConceptInput } from "./conceptFormLogic";
import { evidenceKey } from "./evidence-line";

/** 纯函数：校验表单值与移除证据集合并构建 updateConcept 请求载荷（零组件/DB 依赖）。 */
export function buildCertifiedConceptUpdatePayload(input: {
  readonly data: ConceptDetailResponse;
  readonly values: Partial<ConceptEditFormValues>;
  readonly removedEvidenceKeys: readonly string[];
  readonly editVersionSha: string;
  readonly formDirty: boolean;
}):
  | { readonly ok: true; readonly payload: Parameters<typeof apiClient.updateConcept>[1] }
  | { readonly ok: false; readonly error: string } {
  const { data, values, removedEvidenceKeys, editVersionSha, formDirty } = input;
  const validated = validateAndBuildConceptInput({
    name: values.name ?? "",
    summary: values.summary ?? "",
    keyPoints: values.keyPoints ?? [],
    aliases: values.aliases ?? [],
    tags: values.tags ?? [],
    propertyRows: conceptEditFormValuesToRows(values.propertyRows),
    type: values.type ?? null,
  });
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }

  const removedSet = new Set(removedEvidenceKeys);
  const removeEvidence =
    removedSet.size > 0
      ? data.evidence
          .filter((ev) => removedSet.has(evidenceKey(ev)))
          .map(({ document_id, locator, excerpt }) => ({ document_id, locator, excerpt }))
      : [];
  if (
    removedSet.size > 0 &&
    (data.file_sha256 !== editVersionSha || removeEvidence.length !== removedSet.size)
  ) {
    return { ok: false, error: "概念或所选出处已变化，请重新核对后再移除。" };
  }

  const { name, summary, key_points, properties } = data.concept;
  if (removeEvidence.length > 0) {
    for (const [key, original] of Object.entries(properties)) {
      if (validated.data.properties[key] === String(original).trim()) {
        validated.data.properties[key] = original;
      }
    }
  }

  return {
    ok: true,
    payload: {
      ...(removeEvidence.length > 0 && !formDirty ? { name, summary, key_points } : validated.data),
      ...(removeEvidence.length > 0 ? { remove_evidence: removeEvidence } : {}),
      expected_file_sha256: data.file_sha256,
    },
  };
}

/** 纯函数：从 409 MERGE_CONFLICT 构造冲突合并上下文。 */
export function buildConflictContextFromError(
  err: ApiClientError,
  data: ConceptDetailResponse | undefined,
  payload: Parameters<typeof apiClient.updateConcept>[1],
): ConflictProposalContext | null {
  if (err.code !== "MERGE_CONFLICT" || !data) return null;
  return {
    conceptId: data.concept.id,
    conflictFields: extractConflictFields(err),
    baseFileSha256: data.file_sha256,
    baseSnapshot: {
      name: data.concept.name,
      summary: data.concept.summary,
      key_points: data.concept.key_points,
      aliases: data.concept.aliases,
      tags: data.concept.tags,
      properties: data.concept.properties,
    },
    patchPayload: payload as unknown as Record<string, unknown>,
  };
}
