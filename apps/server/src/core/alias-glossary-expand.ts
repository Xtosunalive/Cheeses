import { type AliasGlossaryEntry, normalizeTerm } from "@cheeses/shared";

/**
 * 全局别名词典（`ontology.yaml#alias_glossary[]`）双向查询扩展辅助：
 * - 当查询词命中任一表项的规范词或别名时，生成等价替换查询串（双向：规范词 ↔ 别名）；
 * - 未命中任何词典项时返回空数组，保证既有检索路径零行为变化。
 */
export interface AliasExpansionResult {
  readonly expandedQueries: readonly string[];
  readonly matchedAliases: readonly string[];
}

export function expandQueryWithAliasGlossary(
  rawQuery: string,
  glossary: readonly AliasGlossaryEntry[],
): AliasExpansionResult {
  const normQ = normalizeTerm(rawQuery);
  if (!normQ || glossary.length === 0) {
    return { expandedQueries: [], matchedAliases: [] };
  }

  const expandedSet = new Set<string>();
  const matchedSet = new Set<string>();

  for (const entry of glossary) {
    const rawForms = [entry.canonical, ...entry.aliases];
    const forms: Array<{ raw: string; norm: string }> = [];
    const seenNorm = new Set<string>();
    for (const raw of rawForms) {
      const norm = normalizeTerm(raw);
      if (!norm || seenNorm.has(norm)) continue;
      seenNorm.add(norm);
      forms.push({ raw, norm });
    }
    if (forms.length < 2) continue;

    for (const src of forms) {
      if (!normQ.includes(src.norm)) continue;
      // 对纯 ASCII 词做边界核验，避免把短英文别名（如 "ai"）误替换进 "email"
      if (/^[a-z0-9_-]+$/.test(src.norm)) {
        const escaped = src.norm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const boundaryRe = new RegExp(`(?:^|[^a-z0-9_])${escaped}(?=$|[^a-z0-9_])`);
        if (!boundaryRe.test(normQ)) continue;
      }

      for (const alt of forms) {
        if (alt.norm === src.norm) continue;
        matchedSet.add(alt.raw);
        const replaced = normQ.replaceAll(src.norm, alt.norm).trim();
        if (replaced && replaced !== normQ) {
          expandedSet.add(replaced);
        }
      }
    }
  }

  return {
    expandedQueries: [...expandedSet],
    matchedAliases: [...matchedSet],
  };
}
