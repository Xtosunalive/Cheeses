import {
  type ConceptProperties,
  MAX_KEY_POINTS,
  MAX_SUMMARY_LENGTH,
  MIN_KEY_POINTS,
  RESERVED_CONCEPT_KEY_SET,
} from "@cheeses/shared";

export interface PropertyRow {
  id: string;
  key: string;
  value: string;
}

let rowCounter = 0;
export function nextRowId(prefix: string): string {
  rowCounter += 1;
  return `${prefix}-${rowCounter}`;
}

export function mergeSuggestedPropertyKeys(
  suggestedKeys: ReadonlyArray<string>,
  knownKeys: ReadonlyArray<string>,
): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const raw of [...suggestedKeys, ...knownKeys]) {
    const key = raw.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(key);
  }
  return merged;
}

export function validateAndBuildConceptInput(input: {
  name: string;
  summary: string;
  keyPoints: string[];
  aliases: string[];
  tags: string[];
  propertyRows: PropertyRow[];
  type?: string | null;
}):
  | {
      ok: true;
      data: {
        name: string;
        type?: string | null;
        summary: string;
        key_points: string[];
        aliases: string[];
        tags: string[];
        properties: ConceptProperties;
      };
    }
  | { ok: false; error: string } {
  const name = input.name.trim();
  if (!name) {
    return { ok: false, error: "概念名称不能为空。" };
  }

  const summary = input.summary.trim();
  if (!summary) {
    return { ok: false, error: "简介不能为空。" };
  }
  if (Array.from(summary).length > MAX_SUMMARY_LENGTH) {
    return { ok: false, error: `简介不能超过 ${MAX_SUMMARY_LENGTH} 字。` };
  }

  const cleanedKeyPoints = input.keyPoints.map((p) => p.trim()).filter(Boolean);
  if (cleanedKeyPoints.length < MIN_KEY_POINTS) {
    return { ok: false, error: `请至少填写 ${MIN_KEY_POINTS} 条核心要点。` };
  }
  if (cleanedKeyPoints.length > MAX_KEY_POINTS) {
    return { ok: false, error: `核心要点最多填写 ${MAX_KEY_POINTS} 条。` };
  }

  const properties: ConceptProperties = {};
  const seenKeys = new Set<string>();
  for (const row of input.propertyRows) {
    const key = row.key.trim();
    const val = row.value.trim();
    if (!key && !val) continue;
    if (!key) {
      return { ok: false, error: "自由属性存在未填写名称的行，请补齐或删除。" };
    }
    if (RESERVED_CONCEPT_KEY_SET.has(key)) {
      return { ok: false, error: `属性名「${key}」为系统保留字段，请更换其他名称。` };
    }
    if (seenKeys.has(key)) {
      return { ok: false, error: `自由属性名「${key}」重复，请保持属性名唯一。` };
    }
    seenKeys.add(key);
    properties[key] = val;
  }

  const aliases = Array.from(new Set(input.aliases.map((a) => a.trim()).filter(Boolean)));
  const tags = Array.from(new Set(input.tags.map((t) => t.trim()).filter(Boolean)));
  const normalizedType =
    input.type === undefined
      ? undefined
      : input.type === null || input.type.trim() === ""
        ? null
        : input.type.trim();

  return {
    ok: true,
    data: {
      name,
      ...(normalizedType !== undefined ? { type: normalizedType } : {}),
      summary,
      key_points: cleanedKeyPoints,
      aliases,
      tags,
      properties,
    },
  };
}
