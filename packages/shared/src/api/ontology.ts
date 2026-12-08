import { z } from "zod";
import { AliasGlossaryEntrySchema, ConceptTypeDefSchema } from "../entities.js";

/**
 * v3.0 M24 概念类型契约（VAL-13，契约 06 §一.2 / 契约 07）：`ontology.yaml#concept_types[]`
 * 为 C 档系统配置——仅 `Owner` 可增删改（非 `Owner` 返 `403`，不走变更申请，经 `Command`
 * 原子写 + 哈希审计链）；`key` 唯一合法（非法/重复返 `422`）。读取对全部已认证身份开放。
 * 推荐属性键名 `suggested_property_keys` 仅前端预填提示，概念保存留空不拦（VAL-13）。
 *
 * v3.1 M25 别名词典契约（ADR-104 / VAL-17，契约 07）：`ontology.yaml#alias_glossary[]`
 * 同为 C 档系统配置——仅 `Owner` 可增删改（非 `Owner` 返 `403`），写经 `Command`
 * 原子写 + 哈希审计链 + `ontology_version` 递增；`canonical` 全表唯一、别名不得与任何
 * 规范词撞名（VAL-17 非法返 `422`）。读取对全部已认证身份开放。
 */

// GET /api/ontology/concept-types
export const ConceptTypesResponseSchema = z.strictObject({
  items: z.array(ConceptTypeDefSchema),
  ontology_version: z.number().int().min(1),
});
export type ConceptTypesResponse = z.infer<typeof ConceptTypesResponseSchema>;

// POST /api/ontology/concept-types（注册新类型；key 重复返 422）
export const ConceptTypeUpsertRequestSchema = z.strictObject({
  key: z.string().trim().min(1).max(32),
  label: z.string().trim().min(1).max(64),
  description: z.string().trim().max(200).optional(),
  suggested_property_keys: z.array(z.string().trim().min(1)).max(20).default([]),
});
export type ConceptTypeUpsertRequest = z.infer<typeof ConceptTypeUpsertRequestSchema>;

// PUT /api/ontology/concept-types/:key（key 不可变，仅改 label/description/suggested_property_keys）
export const ConceptTypeUpdateRequestSchema = z.strictObject({
  label: z.string().trim().min(1).max(64),
  description: z.string().trim().max(200).optional(),
  suggested_property_keys: z.array(z.string().trim().min(1)).max(20).default([]),
});
export type ConceptTypeUpdateRequest = z.infer<typeof ConceptTypeUpdateRequestSchema>;

// POST/PUT/DELETE 共用响应：回写后的全量类型注册表（前端免二次拉取）
export const ConceptTypesWriteResponseSchema = z.strictObject({
  items: z.array(ConceptTypeDefSchema),
  ontology_version: z.number().int().min(1),
});
export type ConceptTypesWriteResponse = z.infer<typeof ConceptTypesWriteResponseSchema>;

// --- v3.1 M25 全局别名词典（ADR-104 / VAL-17；镜像 concept-types 四件套） ---

// GET /api/ontology/alias-glossary（全量词典 + 当前本体版本）
export const AliasGlossaryResponseSchema = z.strictObject({
  items: z.array(AliasGlossaryEntrySchema),
  ontology_version: z.number().int().min(1),
});
export type AliasGlossaryResponse = z.infer<typeof AliasGlossaryResponseSchema>;

// POST /api/ontology/alias-glossary（新增表项；canonical 撞名 / 别名与规范词撞名返 422）
export const AliasGlossaryEntryUpsertRequestSchema = z.strictObject({
  canonical: z.string().trim().min(1).max(120),
  aliases: z.array(z.string().trim().min(1).max(120)).min(1).max(50),
  description: z.string().trim().max(200).optional(),
});
export type AliasGlossaryEntryUpsertRequest = z.infer<typeof AliasGlossaryEntryUpsertRequestSchema>;

// PUT /api/ontology/alias-glossary/:canonical（canonical 不可变，仅改 aliases/description）
export const AliasGlossaryEntryUpdateRequestSchema = z.strictObject({
  aliases: z.array(z.string().trim().min(1).max(120)).min(1).max(50),
  description: z.string().trim().max(200).optional(),
});
export type AliasGlossaryEntryUpdateRequest = z.infer<typeof AliasGlossaryEntryUpdateRequestSchema>;

// POST/PUT/DELETE 共用响应：回写后的全量别名词典（前端免二次拉取）
export const AliasGlossaryWriteResponseSchema = z.strictObject({
  items: z.array(AliasGlossaryEntrySchema),
  ontology_version: z.number().int().min(1),
});
export type AliasGlossaryWriteResponse = z.infer<typeof AliasGlossaryWriteResponseSchema>;
