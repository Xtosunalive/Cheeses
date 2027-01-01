import { type AliasGlossaryEntry, normalizeTerm } from "@cheeses/shared";

/**
 * 概念别名（`Concept.aliases[]`）与全局别名词典（`ontology.yaml#alias_glossary[]`）
 * 双向查询扩展（ADR-113 / #318）：
 * - 查询中出现任一受控概念或词典表项的规范词/别名时，按整句替换为同组其他写法；
 * - 只做整句替换、绝不退化为裸别名，保证多词与精确编号约束不丢；
 * - 内存懒构建倒排索引 + 单次查询扩展上限（`MAX_ALIAS_EXPANSIONS = 12`），零新表零迁移。
 */
export interface AliasQueryExpansion {
  /** 替换后的规范化查询串 */
  readonly query: string;
  /** 本次替换所用的写法（保留原始大小写，供界面标「别名」） */
  readonly via: string;
}

export interface AliasSourceExpansion extends AliasQueryExpansion {
  /** 命中的归一化原词写法（供精确编号门禁区分「原词本身即别名」与「误丢其他编号」） */
  readonly source: string;
}

interface ConceptAliasSource {
  readonly id: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly lifecycle: string;
  readonly certification: string;
  readonly format_status?: string;
}

export interface ConceptAliasRecord {
  readonly concept: ConceptAliasSource;
}

interface NormalizedForm {
  readonly raw: string;
  readonly norm: string;
}

interface NonAsciiIndexItem {
  readonly norm: string;
  readonly forms: readonly NormalizedForm[];
}

interface AliasExpansionIndex {
  readonly asciiMap: ReadonlyMap<string, readonly (readonly NormalizedForm[])[]>;
  readonly nonAsciiByFirstChar: ReadonlyMap<string, readonly NonAsciiIndexItem[]>;
}

export const MAX_ALIAS_EXPANSIONS = 12;

const ASCII_WORD_RE = /^[a-z0-9_-]+$/;
const ASCII_TOKEN_SCAN_RE = /[a-z0-9_-]+/g;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function asciiWordRegExp(norm: string): RegExp {
  return new RegExp(`(^|[^a-z0-9_-])${escapeRegExp(norm)}(?=$|[^a-z0-9_-])`, "g");
}

function replaceForm(normQ: string, srcNorm: string, altNorm: string): string {
  if (!ASCII_WORD_RE.test(srcNorm)) return normQ.replaceAll(srcNorm, altNorm);
  // 只替换独立词，"ai email" 不会把 email 里的 ai 一并换掉
  return normQ.replace(asciiWordRegExp(srcNorm), (_m, lead: string) => `${lead}${altNorm}`);
}

function isEligibleConcept(concept: ConceptAliasSource): boolean {
  return (
    concept.lifecycle === "active" &&
    concept.certification === "certified" &&
    (concept.format_status === undefined || concept.format_status === "valid") &&
    concept.aliases.length > 0
  );
}

function buildForms(canonical: string, aliases: readonly string[]): NormalizedForm[] {
  const forms: NormalizedForm[] = [];
  const seenNorm = new Set<string>();
  for (const raw of [canonical, ...aliases]) {
    const norm = normalizeTerm(raw);
    if (!norm || seenNorm.has(norm)) continue;
    seenNorm.add(norm);
    forms.push({ raw, norm });
  }
  return forms;
}

function indexForms(
  forms: readonly NormalizedForm[],
  asciiMap: Map<string, (readonly NormalizedForm[])[]>,
  nonAsciiByFirstChar: Map<string, NonAsciiIndexItem[]>,
): void {
  if (forms.length < 2) return;
  for (const form of forms) {
    if (ASCII_WORD_RE.test(form.norm)) {
      let bucket = asciiMap.get(form.norm);
      if (!bucket) {
        bucket = [];
        asciiMap.set(form.norm, bucket);
      }
      bucket.push(forms);
    } else {
      const firstChar = form.norm[0]!;
      let bucket = nonAsciiByFirstChar.get(firstChar);
      if (!bucket) {
        bucket = [];
        nonAsciiByFirstChar.set(firstChar, bucket);
      }
      bucket.push({ norm: form.norm, forms });
    }
  }
}

function buildAliasExpansionIndex(
  glossary: readonly AliasGlossaryEntry[],
  concepts?: Iterable<ConceptAliasSource>,
): AliasExpansionIndex {
  const asciiMap = new Map<string, (readonly NormalizedForm[])[]>();
  const nonAsciiByFirstChar = new Map<string, NonAsciiIndexItem[]>();

  if (concepts) {
    const eligible: ConceptAliasSource[] = [];
    for (const concept of concepts) {
      if (isEligibleConcept(concept)) eligible.push(concept);
    }
    eligible.sort((a, b) => a.id.localeCompare(b.id));
    for (const concept of eligible) {
      indexForms(buildForms(concept.name, concept.aliases), asciiMap, nonAsciiByFirstChar);
    }
  }

  for (const entry of glossary) {
    indexForms(buildForms(entry.canonical, entry.aliases), asciiMap, nonAsciiByFirstChar);
  }

  return { asciiMap, nonAsciiByFirstChar };
}

function expandQueryWithAliasIndex(
  rawQuery: string,
  index: AliasExpansionIndex,
  maxExpansions = MAX_ALIAS_EXPANSIONS,
): AliasSourceExpansion[] {
  const normQ = normalizeTerm(rawQuery);
  if (!normQ || maxExpansions <= 0) return [];
  if (index.asciiMap.size === 0 && index.nonAsciiByFirstChar.size === 0) return [];

  const byQuery = new Map<string, { via: string; source: string }>();
  const addGroupExpansions = (srcNorm: string, forms: readonly NormalizedForm[]) => {
    for (const alt of forms) {
      if (byQuery.size >= maxExpansions) return;
      if (alt.norm === srcNorm) continue;
      const replaced = replaceForm(normQ, srcNorm, alt.norm).trim();
      if (replaced && replaced !== normQ && !byQuery.has(replaced)) {
        byQuery.set(replaced, { via: alt.raw, source: srcNorm });
      }
    }
  };

  const asciiMatches = normQ.match(ASCII_TOKEN_SCAN_RE);
  if (asciiMatches) {
    const seenWords = new Set<string>();
    for (const word of asciiMatches) {
      if (byQuery.size >= maxExpansions) break;
      if (seenWords.has(word)) continue;
      seenWords.add(word);
      const groups = index.asciiMap.get(word);
      if (!groups) continue;
      for (const forms of groups) {
        addGroupExpansions(word, forms);
        if (byQuery.size >= maxExpansions) break;
      }
    }
  }

  if (byQuery.size < maxExpansions && index.nonAsciiByFirstChar.size > 0) {
    const seenChars = new Set<string>();
    for (const ch of normQ) {
      if (byQuery.size >= maxExpansions) break;
      if (seenChars.has(ch)) continue;
      seenChars.add(ch);
      const bucket = index.nonAsciiByFirstChar.get(ch);
      if (!bucket) continue;
      for (const item of bucket) {
        if (!normQ.includes(item.norm)) continue;
        addGroupExpansions(item.norm, item.forms);
        if (byQuery.size >= maxExpansions) break;
      }
    }
  }

  return [...byQuery].map(([query, meta]) => ({ query, via: meta.via, source: meta.source }));
}

interface CachedIndexEntry {
  readonly glossaryRef: readonly AliasGlossaryEntry[];
  readonly conceptRefs: readonly ConceptAliasRecord[];
  readonly index: AliasExpansionIndex;
}

const conceptIndexCache = new WeakMap<ReadonlyMap<string, ConceptAliasRecord>, CachedIndexEntry>();

function isCacheFresh(
  cached: CachedIndexEntry,
  glossary: readonly AliasGlossaryEntry[],
  conceptsById: ReadonlyMap<string, ConceptAliasRecord>,
): boolean {
  if (cached.glossaryRef !== glossary) return false;
  if (cached.conceptRefs.length !== conceptsById.size) return false;
  let i = 0;
  for (const rec of conceptsById.values()) {
    if (cached.conceptRefs[i] !== rec) return false;
    i += 1;
  }
  return true;
}

export function expandQueryWithAliases(
  rawQuery: string,
  glossary: readonly AliasGlossaryEntry[],
  conceptsById?: ReadonlyMap<string, ConceptAliasRecord>,
  maxExpansions = MAX_ALIAS_EXPANSIONS,
): AliasSourceExpansion[] {
  if (!conceptsById || conceptsById.size === 0) {
    if (glossary.length === 0) return [];
    return expandQueryWithAliasIndex(rawQuery, buildAliasExpansionIndex(glossary), maxExpansions);
  }
  let cached = conceptIndexCache.get(conceptsById);
  if (!cached || !isCacheFresh(cached, glossary, conceptsById)) {
    const conceptRefs = [...conceptsById.values()];
    const index = buildAliasExpansionIndex(
      glossary,
      conceptRefs.map((rec) => rec.concept),
    );
    cached = { glossaryRef: glossary, conceptRefs, index };
    conceptIndexCache.set(conceptsById, cached);
  }
  return expandQueryWithAliasIndex(rawQuery, cached.index, maxExpansions);
}

export function expandQueryWithAliasGlossary(
  rawQuery: string,
  glossary: readonly AliasGlossaryEntry[],
  maxExpansions = MAX_ALIAS_EXPANSIONS,
): AliasQueryExpansion[] {
  if (glossary.length === 0) return [];
  return expandQueryWithAliasIndex(rawQuery, buildAliasExpansionIndex(glossary), maxExpansions).map(
    ({ query, via }) => ({ query, via }),
  );
}
