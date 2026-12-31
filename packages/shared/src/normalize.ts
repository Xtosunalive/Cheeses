/**
 * Canonical term normalization function shared across discovery, validation,
 * and decisions.yaml rejection fingerprint matching.
 *
 * Pipeline: trim -> collapse whitespace -> lowercase -> Unicode NFKC
 */
export function normalizeTerm(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase().normalize("NFKC");
}

/**
 * Generates the canonical concept fingerprint stored in ontology/decisions.yaml.
 * Format: "concept:" + normalizeTerm(raw)
 */
export function conceptFingerprint(raw: string): string {
  return `concept:${normalizeTerm(raw)}`;
}

/**
 * 关系永久驳回指纹（契约 06 §2.2，1.0 新增）：
 * Format: "relation:" + normalizeTerm(source) + "|" + relationType + "|" + normalizeTerm(target)
 */
export function relationFingerprint(
  sourceName: string,
  relationType: string,
  targetName: string,
): string {
  return `relation:${normalizeTerm(sourceName)}|${relationType}|${normalizeTerm(targetName)}`;
}

/**
 * 确定性去重候选永久忽略指纹（v3.0 M23，对称规范序）：
 * Format: "dedupe:" + min(refKeyA, refKeyB) + "|" + max(refKeyA, refKeyB)
 */
export function dedupeCandidateFingerprint(
  left: { readonly ref_kind: "concept" | "pending"; readonly ref_id: string },
  right: { readonly ref_kind: "concept" | "pending"; readonly ref_id: string },
): string {
  const a = `${left.ref_kind}:${left.ref_id}`;
  const b = `${right.ref_kind}:${right.ref_id}`;
  return a <= b ? `dedupe:${a}|${b}` : `dedupe:${b}|${a}`;
}

/**
 * 确定性建图建议永久忽略指纹（v3.0 M23）：
 * Format: "relation_suggestion:" + sourceId + "|" + relationType + "|" + targetId
 */
export function relationSuggestionFingerprint(
  sourceId: string,
  relationType: string,
  targetId: string,
): string {
  return `relation_suggestion:${sourceId}|${relationType}|${targetId}`;
}

/**
 * VAL-14 短英文词判定：去首尾空白后为纯 ASCII 字母数字缩写（至少含 1 个英文字母）且长度 <= 3
 * （如 AI / API / RAG / SQL / PR / UI / K8s），极易跨语义误合并，强制标歧义禁止批量合并。
 */
export function isShortEnglishTerm(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 3) return false;
  return /^[A-Za-z0-9_+-]+$/.test(trimmed) && /[A-Za-z]/.test(trimmed);
}

/** 单行定位格式。保留显示用的前导零，范围定位由各自契约处理。 */
export function locatorDigits(locator?: string | null): string | undefined {
  return locator ? /^L?(\d+)$/i.exec(locator.trim())?.[1] : undefined;
}

/** 只接受从 1 开始的单行行号，无法跳转时由调用方选择回退值。 */
export function parseLocatorLine(locator?: string | null): number | undefined {
  const digits = locatorDigits(locator);
  if (!digits) return undefined;
  const line = Number(digits);
  return Number.isInteger(line) && line > 0 ? line : undefined;
}
