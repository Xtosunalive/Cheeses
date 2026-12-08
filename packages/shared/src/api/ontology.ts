import { z } from "zod";
import { ConceptTypeDefSchema } from "../entities.js";

/**
 * v3.0 M24 概念类型契约（VAL-13，契约 06 §一.2 / 契约 07）：`ontology.yaml#concept_types[]`
 * 为 C 档系统配置——仅 `Owner` 可增删改（非 `Owner` 返 `403`，不走变更申请，经 `Command`
 * 原子写 + 哈希审计链）；`key` 唯一合法（非法/重复返 `422`）。读取对全部已认证身份开放。
 * 推荐属性键名 `suggested_property_keys` 仅前端预填提示，概念保存留空不拦（VAL-13）。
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
