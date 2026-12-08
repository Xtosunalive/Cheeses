import { CheesesError, type ConceptTypeDef } from "@cheeses/shared";

/**
 * VAL-13 校验模块（v3.0 M24，契约 06 §三；自 validator.ts 拆出守单文件 ≤ 400 行红线，
 * AGENTS §3——与 VAL-02 `validator-relations.ts`、VAL-07 `validator-domain.ts` 同一拆分惯例）。
 */

/**
 * VAL-13（v3.0，契约 06 §三）：可选概念类型写前校验——省略/null/空白视为未分类直接放行
 * （旧库零迁移）；非空 key 必须匹配 `ontology.yaml#concept_types[]` 已注册项，未注册返 422。
 * 推荐属性键名仅前端预填提示，本函数绝不因推荐键留空而拦截。
 */
export function validateConceptTypeKey(
  type: string | null | undefined,
  registeredTypes: readonly { readonly key: string }[],
): void {
  if (type === undefined || type === null || type.trim() === "") {
    return;
  }
  const key = type.trim();
  if (!registeredTypes.some((def) => def.key === key)) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `概念类型 "${key}" 未在 ontology.yaml#concept_types[] 注册。`,
      {
        details: [{ rule: "VAL-13", field: "type", message: `未注册的概念类型 key "${key}"` }],
        remediation: "请先在概念类型管理中注册该类型，或将概念保留为未分类。",
      },
    );
  }
}

/**
 * VAL-13（v3.0）：`ontology.yaml#concept_types[]` 注册表自身合法性——key/label 非空、
 * key 全表唯一（trim 后精确比对）；`suggested_property_keys` 为松散推荐（仅非空校验，
 * 由 Zod `ConceptTypeDefSchema` 承担，此处不做业务拦截）。
 */
export function validateConceptTypeDefs(defs: readonly ConceptTypeDef[], file?: string): void {
  const seenKeys = new Set<string>();
  for (const def of defs) {
    const key = def.key.trim();
    if (key.length === 0) {
      throw new CheesesError(422, "VALIDATION_ERROR", "概念类型 key 不能为空。", {
        details: [
          {
            rule: "VAL-13",
            ...(file ? { file } : {}),
            field: "concept_types.key",
            message: "key 不能为空白字符串",
          },
        ],
      });
    }
    if (seenKeys.has(key)) {
      throw new CheesesError(422, "VALIDATION_ERROR", `概念类型 key "${key}" 重复注册。`, {
        details: [
          {
            rule: "VAL-13",
            ...(file ? { file } : {}),
            field: "concept_types.key",
            message: `key "${key}" 必须全表唯一`,
          },
        ],
      });
    }
    seenKeys.add(key);
    if (def.label.trim().length === 0) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        `概念类型 "${key}" 的显示名（label）不能为空。`,
        {
          details: [
            {
              rule: "VAL-13",
              ...(file ? { file } : {}),
              field: "concept_types.label",
              message: "label 不能为空",
            },
          ],
        },
      );
    }
  }
}
