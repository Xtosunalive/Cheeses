import type { Concept, ConceptProperties, Evidence } from "@cheeses/shared";
import { evidenceIdentityKey } from "./validator.js";

/**
 * 字段级 3-Way 自动合并引擎（ADR-088 / 契约 06 VAL-10）：
 * - 集合字段（`aliases` / `tags` / `domain_ids` / `evidence`）：按 Base->Current 与 Base->Incoming 增删三向无损合并；
 * - 映射字段（`properties`）：逐键三向合并，同键双改不同值判冲突；
 * - 标量与块字段（`name` / `summary` / `key_points`）：单方修改自动合入，同字段双改不同值返 `conflict_fields[]`。
 */

export interface MergeConceptPatch {
  readonly name?: string;
  /** v3.0 M24（VAL-13）：可选概念类型；null/空串 = 清为未分类，省略 = 不触碰。 */
  readonly type?: string | null;
  readonly aliases?: readonly string[];
  readonly summary?: string;
  readonly key_points?: readonly string[];
  readonly tags?: readonly string[];
  readonly domain_ids?: readonly string[];
  readonly properties?: ConceptProperties;
  readonly append_evidence?: Evidence;
  readonly remove_evidence?: readonly {
    readonly document_id: string;
    readonly locator: string;
    readonly excerpt: string;
  }[];
  readonly evidence?: readonly Evidence[];
}

export type MergeConceptResult =
  | {
      readonly conflict: false;
      readonly merged: Concept;
      readonly merged_fields: readonly string[];
    }
  | {
      readonly conflict: true;
      readonly reason: "FIELD_CONFLICT";
      readonly conflict_fields: readonly string[];
    };

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function normalizeStringList(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function mergeStringSet(
  baseList: readonly string[],
  currentList: readonly string[],
  incomingList: readonly string[] | undefined,
): { readonly value: string[]; readonly changedByIncoming: boolean } {
  if (incomingList === undefined) {
    return { value: [...currentList], changedByIncoming: false };
  }
  const baseNorm = normalizeStringList(baseList);
  const currentNorm = normalizeStringList(currentList);
  const incomingNorm = normalizeStringList(incomingList);

  const baseSet = new Set(baseNorm);
  const currentSet = new Set(currentNorm);
  const incomingSet = new Set(incomingNorm);

  const removedByCurrent = new Set(baseNorm.filter((x) => !currentSet.has(x)));
  const removedByIncoming = new Set(baseNorm.filter((x) => !incomingSet.has(x)));

  const merged: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (item: string) => {
    if (!seen.has(item)) {
      seen.add(item);
      merged.push(item);
    }
  };

  for (const item of currentNorm) {
    if (!removedByIncoming.has(item)) {
      pushUnique(item);
    }
  }
  for (const item of incomingNorm) {
    if (!baseSet.has(item) && !removedByCurrent.has(item)) {
      pushUnique(item);
    }
  }

  const changedByIncoming =
    !arraysEqual(baseNorm, incomingNorm) && !arraysEqual(currentNorm, merged);
  return { value: merged, changedByIncoming };
}

function buildIncomingEvidenceTarget(
  baseEvidence: readonly Evidence[],
  patch: MergeConceptPatch,
): { readonly items: readonly Evidence[]; readonly touched: boolean } {
  if (patch.evidence !== undefined) {
    return { items: patch.evidence, touched: true };
  }
  const hasRemove = Boolean(patch.remove_evidence && patch.remove_evidence.length > 0);
  const hasAppend = Boolean(patch.append_evidence);
  if (!hasRemove && !hasAppend) {
    return { items: baseEvidence, touched: false };
  }
  const removeKeys = new Set((patch.remove_evidence ?? []).map(evidenceIdentityKey));
  const next = baseEvidence.filter((ev) => !removeKeys.has(evidenceIdentityKey(ev)));
  if (patch.append_evidence) {
    const key = evidenceIdentityKey(patch.append_evidence);
    if (!next.some((ev) => evidenceIdentityKey(ev) === key)) {
      next.push(patch.append_evidence);
    }
  }
  return { items: next, touched: true };
}

function mergeEvidenceSet(
  baseList: readonly Evidence[],
  currentList: readonly Evidence[],
  patch: MergeConceptPatch,
): { readonly value: Evidence[]; readonly changedByIncoming: boolean } {
  const incoming = buildIncomingEvidenceTarget(baseList, patch);
  if (!incoming.touched) {
    return { value: [...currentList], changedByIncoming: false };
  }

  const baseKeys = new Set(baseList.map(evidenceIdentityKey));
  const currentKeys = new Set(currentList.map(evidenceIdentityKey));
  const incomingKeys = new Set(incoming.items.map(evidenceIdentityKey));

  const removedByCurrent = new Set([...baseKeys].filter((k) => !currentKeys.has(k)));
  const removedByIncoming = new Set([...baseKeys].filter((k) => !incomingKeys.has(k)));

  const merged: Evidence[] = [];
  const seen = new Set<string>();
  const pushUnique = (ev: Evidence) => {
    const k = evidenceIdentityKey(ev);
    if (!seen.has(k)) {
      seen.add(k);
      merged.push(ev);
    }
  };

  for (const ev of currentList) {
    if (!removedByIncoming.has(evidenceIdentityKey(ev))) {
      pushUnique(ev);
    }
  }
  for (const ev of incoming.items) {
    const k = evidenceIdentityKey(ev);
    if (!baseKeys.has(k) && !removedByCurrent.has(k)) {
      pushUnique(ev);
    }
  }

  return { value: merged, changedByIncoming: true };
}

function mergePropertiesMap(
  baseProps: ConceptProperties,
  currentProps: ConceptProperties,
  incomingProps: ConceptProperties | undefined,
  conflictFields: string[],
  mergedFields: string[],
): ConceptProperties {
  if (incomingProps === undefined) {
    return { ...currentProps };
  }
  const allKeys = new Set([
    ...Object.keys(baseProps),
    ...Object.keys(currentProps),
    ...Object.keys(incomingProps),
  ]);
  const result: ConceptProperties = {};

  for (const key of allKeys) {
    const bVal = baseProps[key];
    const cVal = currentProps[key];
    const iVal = incomingProps[key];
    const cChanged = cVal !== bVal;
    const iChanged = iVal !== bVal;

    if (cChanged && iChanged && cVal !== iVal) {
      conflictFields.push(`properties.${key}`);
      continue;
    }
    if (iChanged) {
      if (iVal !== undefined) {
        result[key] = iVal;
      }
      mergedFields.push(`properties.${key}`);
      continue;
    }
    if (cVal !== undefined) {
      result[key] = cVal;
    }
  }
  return result;
}

export function mergeConceptThreeWay(
  base: Concept,
  current: Concept,
  incomingPatch: MergeConceptPatch,
): MergeConceptResult {
  const conflictFields: string[] = [];
  const mergedFields: string[] = [];

  // 1. Scalar: name
  const incomingName = incomingPatch.name !== undefined ? incomingPatch.name.trim() : base.name;
  let mergedName = current.name;
  if (incomingPatch.name !== undefined) {
    const cChanged = current.name !== base.name;
    const iChanged = incomingName !== base.name;
    if (cChanged && iChanged && current.name !== incomingName) {
      conflictFields.push("name");
    } else if (iChanged) {
      mergedName = incomingName;
      mergedFields.push("name");
    }
  }

  // 2. Scalar: summary
  const incomingSummary =
    incomingPatch.summary !== undefined ? incomingPatch.summary.trim() : base.summary;
  let mergedSummary = current.summary;
  if (incomingPatch.summary !== undefined) {
    const cChanged = current.summary !== base.summary;
    const iChanged = incomingSummary !== base.summary;
    if (cChanged && iChanged && current.summary !== incomingSummary) {
      conflictFields.push("summary");
    } else if (iChanged) {
      mergedSummary = incomingSummary;
      mergedFields.push("summary");
    }
  }

  // 2.5 Scalar: type（v3.0 M24 VAL-13；null/空串 = 清为未分类，省略 = 保留现值）
  let mergedType: string | undefined = current.type;
  if (incomingPatch.type !== undefined) {
    const incomingType = incomingPatch.type?.trim() || undefined;
    const cChanged = (current.type ?? undefined) !== (base.type ?? undefined);
    const iChanged = incomingType !== (base.type ?? undefined);
    if (cChanged && iChanged && (current.type ?? undefined) !== incomingType) {
      conflictFields.push("type");
    } else if (iChanged) {
      mergedType = incomingType;
      mergedFields.push("type");
    }
  }

  // 3. Block: key_points
  const incomingKeyPoints =
    incomingPatch.key_points !== undefined
      ? incomingPatch.key_points.map((k) => k.trim()).filter(Boolean)
      : base.key_points;
  let mergedKeyPoints = current.key_points;
  if (incomingPatch.key_points !== undefined) {
    const cChanged = !arraysEqual(current.key_points, base.key_points);
    const iChanged = !arraysEqual(incomingKeyPoints, base.key_points);
    if (cChanged && iChanged && !arraysEqual(current.key_points, incomingKeyPoints)) {
      conflictFields.push("key_points");
    } else if (iChanged) {
      mergedKeyPoints = incomingKeyPoints;
      mergedFields.push("key_points");
    }
  }

  // 4. Sets: aliases, tags, domain_ids, evidence
  const aliasesMerged = mergeStringSet(base.aliases, current.aliases, incomingPatch.aliases);
  if (aliasesMerged.changedByIncoming) mergedFields.push("aliases");

  const tagsMerged = mergeStringSet(base.tags, current.tags, incomingPatch.tags);
  if (tagsMerged.changedByIncoming) mergedFields.push("tags");

  const domainsMerged = mergeStringSet(
    base.domain_ids,
    current.domain_ids,
    incomingPatch.domain_ids,
  );
  if (domainsMerged.changedByIncoming) mergedFields.push("domain_ids");

  const evidenceMerged = mergeEvidenceSet(base.evidence, current.evidence, incomingPatch);
  if (evidenceMerged.changedByIncoming) mergedFields.push("evidence");

  // 5. Map: properties
  const mergedProperties = mergePropertiesMap(
    base.properties,
    current.properties,
    incomingPatch.properties,
    conflictFields,
    mergedFields,
  );

  if (conflictFields.length > 0) {
    return {
      conflict: true,
      reason: "FIELD_CONFLICT",
      conflict_fields: conflictFields,
    };
  }

  // v3.0 M24（VAL-13）：type 需支持「清为未分类」，不能用 ...current 携带旧值——
  // 先摘除现值，仅在合并结果非空时回填（省略键即未分类，保持旧文件字节兼容）。
  const { type: _currentType, ...currentRest } = current;
  const mergedConcept: Concept = {
    ...currentRest,
    name: mergedName,
    aliases: aliasesMerged.value,
    summary: mergedSummary,
    key_points: mergedKeyPoints,
    tags: tagsMerged.value,
    domain_ids: domainsMerged.value.length > 0 ? domainsMerged.value : current.domain_ids,
    properties: mergedProperties,
    evidence: evidenceMerged.value,
  };
  if (mergedType) {
    mergedConcept.type = mergedType;
  }

  return {
    conflict: false,
    merged: mergedConcept,
    merged_fields: mergedFields,
  };
}
