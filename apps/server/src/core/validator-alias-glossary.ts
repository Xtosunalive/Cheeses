import { type AliasGlossaryEntry, CheesesError } from "@cheeses/shared";

/**
 * VAL-17 校验模块（v3.1 M25，契约 06 §二；自 validator.ts 拆出守单文件 ≤ 400 行红线，
 * AGENTS §3——与 VAL-13 `validator-concept-types.ts`、VAL-02 `validator-relations.ts`
 * 同一拆分惯例）。
 */

/** VAL-17（v3.1）：`alias_glossary[]` 全表条目上限（契约 06 §二）。 */
const MAX_ALIAS_GLOSSARY_ENTRIES = 500;

/**
 * VAL-17（v3.1，契约 06 §二）：`ontology.yaml#alias_glossary[]` 全表校验——
 * canonical（trim 后）全表唯一非空；每条 aliases ≥ 1 且条内去重非空；任一别名不得与
 * 任何规范词撞名（trim 后精确比对，与 VAL-13 同一口径）；全表 ≤ 500 条。违规抛
 * `CheesesError(422, "VALIDATION_ERROR")`，details 带 `rule: "VAL-17"` 与
 * `field: "alias_glossary.canonical | alias_glossary.aliases"`。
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

  // 第一遍：canonical 非空 + 全表唯一（trim 后精确比对）
  const canonicals = new Set<string>();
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
    if (canonicals.has(canonical)) {
      throw new CheesesError(422, "VALIDATION_ERROR", `规范词 "${canonical}" 在别名词典中重复。`, {
        details: [
          {
            rule: "VAL-17",
            ...(file ? { file } : {}),
            field: "alias_glossary.canonical",
            message: `canonical "${canonical}" 必须全表唯一`,
          },
        ],
        remediation: "请合并重复规范词，或将其中一条改挂到既有规范词的别名下。",
      });
    }
    canonicals.add(canonical);
  }

  // 第二遍：别名非空、条内去重、不得与任何规范词撞名（对照全表 canonical 集）
  for (const entry of entries) {
    const seenAliases = new Set<string>();
    for (const rawAlias of entry.aliases) {
      const alias = rawAlias.trim();
      if (alias.length === 0) {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          `规范词 "${entry.canonical.trim()}" 的别名不能为空。`,
          {
            details: [
              {
                rule: "VAL-17",
                ...(file ? { file } : {}),
                field: "alias_glossary.aliases",
                message: "aliases 不能包含空白字符串",
              },
            ],
          },
        );
      }
      if (seenAliases.has(alias)) {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          `规范词 "${entry.canonical.trim()}" 的别名 "${alias}" 条内重复。`,
          {
            details: [
              {
                rule: "VAL-17",
                ...(file ? { file } : {}),
                field: "alias_glossary.aliases",
                message: `别名 "${alias}" 必须条内去重`,
              },
            ],
          },
        );
      }
      if (canonicals.has(alias)) {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          `别名 "${alias}" 与既有规范词撞名（canonical 命名空间唯一）。`,
          {
            details: [
              {
                rule: "VAL-17",
                ...(file ? { file } : {}),
                field: "alias_glossary.aliases",
                message: `别名 "${alias}" 不得与任何 canonical 撞名`,
              },
            ],
            remediation: "请将撞名词直接登记为规范词，或改用其他别名写法。",
          },
        );
      }
      seenAliases.add(alias);
    }
    if (seenAliases.size === 0) {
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
