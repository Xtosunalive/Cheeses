import { type AliasGlossaryEntry, normalizeTerm } from "@cheeses/shared";

/**
 * 全局别名词典（`ontology.yaml#alias_glossary[]`）双向查询扩展（ADR-113）：
 * - 查询中出现任一表项的规范词或别名时，按整句替换为同表项其他写法，生成等价查询；
 * - 只做整句替换、绝不退化为裸别名，保证多词与精确编号约束不丢；
 * - 词典为空或未命中任何表项时返回空数组，既有检索路径零行为变化。
 */
export interface AliasQueryExpansion {
  /** 替换后的规范化查询串 */
  readonly query: string;
  /** 本次替换所用的写法（保留词典原始大小写，供界面标「别名」） */
  readonly via: string;
}

const ASCII_WORD_RE = /^[a-z0-9_-]+$/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function asciiWordRegExp(norm: string): RegExp {
  return new RegExp(`(^|[^a-z0-9_])${escapeRegExp(norm)}(?=$|[^a-z0-9_])`, "g");
}

function occursInQuery(normQ: string, norm: string): boolean {
  if (!normQ.includes(norm)) return false;
  // 纯 ASCII 写法做词边界核验，避免把短英文别名（如 "ai"）误替换进 "email"
  if (!ASCII_WORD_RE.test(norm)) return true;
  return asciiWordRegExp(norm).test(normQ);
}

function replaceForm(normQ: string, srcNorm: string, altNorm: string): string {
  if (!ASCII_WORD_RE.test(srcNorm)) return normQ.replaceAll(srcNorm, altNorm);
  // 只替换独立词，"ai email" 不会把 email 里的 ai 一并换掉
  return normQ.replace(asciiWordRegExp(srcNorm), (_m, lead: string) => `${lead}${altNorm}`);
}

export function expandQueryWithAliasGlossary(
  rawQuery: string,
  glossary: readonly AliasGlossaryEntry[],
): AliasQueryExpansion[] {
  const normQ = normalizeTerm(rawQuery);
  if (!normQ || glossary.length === 0) return [];

  const byQuery = new Map<string, string>();
  for (const entry of glossary) {
    const forms: Array<{ raw: string; norm: string }> = [];
    const seenNorm = new Set<string>();
    for (const raw of [entry.canonical, ...entry.aliases]) {
      const norm = normalizeTerm(raw);
      if (!norm || seenNorm.has(norm)) continue;
      seenNorm.add(norm);
      forms.push({ raw, norm });
    }
    if (forms.length < 2) continue;

    for (const src of forms) {
      if (!occursInQuery(normQ, src.norm)) continue;
      for (const alt of forms) {
        if (alt.norm === src.norm) continue;
        const replaced = replaceForm(normQ, src.norm, alt.norm).trim();
        if (replaced && replaced !== normQ && !byQuery.has(replaced)) {
          byQuery.set(replaced, alt.raw);
        }
      }
    }
  }

  return [...byQuery].map(([query, via]) => ({ query, via }));
}
