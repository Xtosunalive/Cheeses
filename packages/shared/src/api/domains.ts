import { z } from "zod";
import { DomainColorSchema, DomainSchema } from "../entities.js";

/**
 * 生长型逻辑知识域 CRUD 契约（契约 07 §2.1「1.0 新」行，ADR-049；`v1.3` 按 ADR-073 纯语义化）：
 - 维护 `ontology.yaml#domains[]`（VAL-07），同事务重算文档纯主题归属与概念
   `mcp_accessible`（归 Agent-Server 的 domains/ontology 编排）；
 - 写请求已剔除 `ai_accessible`（零兼容层：`.strict()` 下旧客户端传该字段直接 `422`），
   云端 AI 加工与 MCP 暴露边界一律走 `PATCH /api/settings/access-policy`。
 */

// POST /api/domains
export const CreateDomainRequestSchema = z.strictObject({
  name: z.string().trim().min(1, "知识域名称不能为空"),
  description: z.string().optional(),
  color: DomainColorSchema.optional(),
  match_tags: z.array(z.string().trim().min(1)).optional().default([]),
  linked_doc_ids: z.array(z.string().min(1)).optional().default([]),
  linked_dir_prefixes: z.array(z.string().trim().min(1)).optional().default([]),
  // 契约 07 §2.1 载荷字段：保存时把这些已确认概念直接挂到本域（写入概念 domain_ids）。
  linked_concept_ids: z.array(z.string().min(1)).optional().default([]),
});
export type CreateDomainRequest = z.infer<typeof CreateDomainRequestSchema>;

// PATCH /api/domains/:id
export const UpdateDomainRequestSchema = z.strictObject({
  name: z.string().trim().min(1).optional(),
  description: z.string().optional(),
  color: DomainColorSchema.optional(),
  match_tags: z.array(z.string().trim().min(1)).optional(),
  linked_doc_ids: z.array(z.string().min(1)).optional(),
  linked_dir_prefixes: z.array(z.string().trim().min(1)).optional(),
  linked_concept_ids: z.array(z.string().min(1)).optional(),
});
export type UpdateDomainRequest = z.infer<typeof UpdateDomainRequestSchema>;

// POST/PATCH /api/domains 统一响应：{ domain, ontology_version }
export const DomainWriteResponseSchema = z.strictObject({
  domain: DomainSchema,
  ontology_version: z.number().int().min(1),
});
export type DomainWriteResponse = z.infer<typeof DomainWriteResponseSchema>;

// DELETE /api/domains/:id（默认域 409 DEFAULT_DOMAIN_LOCKED；孤儿概念自动回挂默认域）
export const DeleteDomainResponseSchema = z.strictObject({
  deleted: z.literal(true),
  ontology_version: z.number().int().min(1),
});
export type DeleteDomainResponse = z.infer<typeof DeleteDomainResponseSchema>;

// GET /api/domains
export const ListDomainsResponseSchema = z.strictObject({
  domains: z.array(DomainSchema),
  ontology_version: z.number().int().min(1),
});
export type ListDomainsResponse = z.infer<typeof ListDomainsResponseSchema>;
