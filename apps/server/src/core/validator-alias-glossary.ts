import { type AliasGlossaryEntry, CheesesError, normalizeTerm } from "@cheeses/shared";

/**
 * VAL-17 校验模块（v3.1 M25，契约 06 §二；自 validator.ts 拆出守单文件 ≤ 400 行红线，
 * AGENTS §3——与 VAL-13 `validator-concept-types.ts`、VAL-02 `validator-relations.ts`
 * 同一拆分惯例）。
 */

/** VAL-17（v3.1）：`alias_glossary[]` 全表条目上限（契约 06 §二）。 */
const MAX_ALIAS_GLOSSARY_ENTRIES = 500;

/**
 * VAL-17（v3.1，契约 06 §二）：`ontology.yaml#alias_glossary[]` 全表校验。
 * 判重口径与去重召回链路（`dedupe-detector.ts` 的 normalizeTerm 单 Map）严格同形——
 * 全部按 `normalizeTerm`（trim + 空白折叠 + 小写 + NFKC）判形：canonical 全表唯一非空；
 * 每条别名非空且条内、全表双重去重；任一别名不得与任何规范词撞形。大小写/空白变体
 * 在召回端本就落入同一键，校验侧不同形判重会静默覆盖（终验裁决 #64 硬伤 4）。
 * 全表 ≤ 500 条。违规抛 `CheesesError(422, "VALIDATION_ERROR")`，details 带
 * `rule: "VAL-17"` 与 `field: "alias_glossary.canonical | alias_glossary.aliases"`。
 */
export function validateAliasGlossaryDefs(
  entries: readonly AliasGlossaryEntry[],
  file?: string,
): void {
  if (entries.length > MAX_ALIAS_GLOSSARY_ENTRIES) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `别名词典全表不能超过 ${MAX_ALIAS_GLOSSARY_ENTRIES} 条（当前 ${entries.length} 条）。`,
      {
        details: [
          {
            rule: "VAL-17",
            ...(file ? { file } : {}),
            field: "alias_glossary",
            message: `全表最多 ${MAX_ALIAS_GLOSSARY_ENTRIES} 条`,
          },
        ],
        remediation: "请合并语义重复的规范词，或清理不再使用的曾用名后重试。",
      },
    );
  }

  // 第一遍：canonical 非空 + 全表唯一（normalizeTerm 同形判重；报错点名既有词条）
  const canonicalShapes = new Map<string, string>();
  for (const entry of entries) {
    const canonical = entry.canonical.trim();
    if (canonical.length === 0) {
      throw new CheesesError(422, "VALIDATION_ERROR", "别名词典规范词（canonical）不能为空。", {
        details: [
          {
            rule: "VAL-17",
            ...(file ? { file } : {}),
            field: "alias_glossary.canonical",
            message: "canonical 不能为空白字符串",
          },
        ],
      });
    }
    const shape = normalizeTerm(canonical);
    const existingCanonical = canonicalShapes.get(shape);
    if (existingCanonical !== undefined) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        `规范词 "${canonical}" 与词条「${existingCanonical}」同名（仅大小写/空白差异也算同一个词）——请只保留一处登记，其余改挂为它的别名。`,
        {
          details: [
            {
              rule: "VAL-17",
              ...(file ? { file } : {}),
              field: "alias_glossary.canonical",
              message: `规范词 "${canonical}" 与词条「${existingCanonical}」同名`,
            },
          ],
          remediation: `请删除其一，只保留「${existingCanonical}」词条。`,
        },
      );
    }
    canonicalShapes.set(shape, canonical);
  }

  // 第二遍：别名非空、条内与全表双重去重、不得与任何规范词撞形（召回单 Map 同键防覆盖；
  // 报错一律点名既有词条并给出解法，零开发腔）
  const aliasShapes = new Map<string, { alias: string; canonical: string }>();
  for (const entry of entries) {
    const canonical = entry.canonical.trim();
    const seenInEntry = new Set<string>();
    for (const rawAlias of entry.aliases) {
      const alias = rawAlias.trim();
      if (alias.length === 0) {
        throw new CheesesError(422, "VALIDATION_ERROR", `词条「${canonical}」的别名不能为空。`, {
          details: [
            {
              rule: "VAL-17",
              ...(file ? { file } : {}),
              field: "alias_glossary.aliases",
              message: "aliases 不能包含空白字符串",
            },
          ],
        });
      }
      const shape = normalizeTerm(alias);
      if (seenInEntry.has(shape)) {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          `词条「${canonical}」的别名 "${alias}" 在本条内重复（仅大小写/空白差异也算同一个词）——请删掉重复项。`,
          {
            details: [
              {
                rule: "VAL-17",
                ...(file ? { file } : {}),
                field: "alias_glossary.aliases",
                message: `别名 "${alias}" 在词条「${canonical}」内重复`,
              },
            ],
          },
        );
      }
      const existingAlias = aliasShapes.get(shape);
      if (existingAlias !== undefined) {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          `别名 "${alias}" 已被词条「${existingAlias.canonical}」占用——同一个词只能登记在一处，请保留一处并删除其余。`,
          {
            details: [
              {
                rule: "VAL-17",
                ...(file ? { file } : {}),
                field: "alias_glossary.aliases",
                message: `别名 "${alias}" 已被词条「${existingAlias.canonical}」占用`,
              },
            ],
            remediation: `请编辑「${existingAlias.canonical}」词条，把要加的词并入它的别名。`,
          },
        );
      }
      const existingCanonical = canonicalShapes.get(shape);
      if (existingCanonical !== undefined) {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          `别名 "${alias}" 已是词条「${existingCanonical}」的规范词——请编辑「${existingCanonical}」词条添加别名，或换一个写法。`,
          {
            details: [
              {
                rule: "VAL-17",
                ...(file ? { file } : {}),
                field: "alias_glossary.aliases",
                message: `别名 "${alias}" 已是词条「${existingCanonical}」的规范词`,
              },
            ],
            remediation: `请编辑「${existingCanonical}」词条添加别名，或换一个写法。`,
          },
        );
      }
      seenInEntry.add(shape);
      aliasShapes.set(shape, { alias, canonical });
    }
    if (seenInEntry.size === 0) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        `规范词 "${entry.canonical.trim()}" 至少需要 1 条非空别名。`,
        {
          details: [
            {
              rule: "VAL-17",
              ...(file ? { file } : {}),
              field: "alias_glossary.aliases",
              message: "aliases 至少包含 1 条非空内容",
            },
          ],
        },
      );
    }
  }
}
