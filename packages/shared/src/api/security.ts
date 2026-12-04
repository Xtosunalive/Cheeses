import { z } from "zod";
import {
  type PiiConfig,
  PiiConfigSchema,
  type PiiMatchType,
  PiiMatchTypeSchema,
  type PiiMode,
  PiiModeSchema,
} from "../local-security.js";

/**
 * 本机安全配置接口契约（契约 07 §2.2「1.0 新」，仅 LocalOwner）：
 * 读写 `.cheeses/local-security.json`（0600，不入 Git）；非法正则写入前返 422。
 */

// GET /api/settings/security（PATCH pii / items CRUD / audit-retention 复用同一响应形态）
export const SecuritySettingsResponseSchema = z.strictObject({
  pii: PiiConfigSchema,
  audit_retention_days: z.number().int().min(1).max(3650),
  mcp_token_masked: z.string().min(1),
});
export type SecuritySettingsResponse = z.infer<typeof SecuritySettingsResponseSchema>;

// PATCH /api/settings/pii（总开关 + 处置模式 + 4 项内置开关部分更新 + 误报白名单写通道）
export const UpdatePiiBuiltinCategoriesSchema = z.strictObject({
  api_key: z.boolean().optional(),
  cn_id_card: z.boolean().optional(),
  cn_phone: z.boolean().optional(),
  email: z.boolean().optional(),
});
export type UpdatePiiBuiltinCategories = z.infer<typeof UpdatePiiBuiltinCategoriesSchema>;

/**
 * 只传的键生效（部分更新语义）；白名单为操作式写通道：`allowlist_add` 追加去重、
 * `allowlist_remove` 移除，回显始终走 `SecuritySettingsResponse.pii.allowlist` 全量。
 */
export const UpdatePiiSettingsRequestSchema = z.strictObject({
  enabled_for_cloud: z.boolean().optional(),
  mode: PiiModeSchema.optional(),
  builtin_categories: UpdatePiiBuiltinCategoriesSchema.optional(),
  allowlist_add: z.array(z.string().trim().min(1)).optional(),
  allowlist_remove: z.array(z.string().trim().min(1)).optional(),
});
export type UpdatePiiSettingsRequest = z.infer<typeof UpdatePiiSettingsRequestSchema>;

// POST /api/settings/pii/items（新建个人敏感项；id 由服务端生成）
export const CreatePiiItemRequestSchema = z.strictObject({
  name: z.string().trim().min(1, "名称不能为空"),
  match_type: PiiMatchTypeSchema,
  pattern: z.string().trim().min(1, "匹配内容不能为空"),
  placeholder: z.string().trim().min(1, "占位符不能为空"),
  enabled: z.boolean().optional().default(true),
});
export type CreatePiiItemRequest = z.infer<typeof CreatePiiItemRequestSchema>;

// PATCH /api/settings/pii/items（按 id 局部更新单项）
export const UpdatePiiItemRequestSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().trim().min(1).optional(),
  match_type: PiiMatchTypeSchema.optional(),
  pattern: z.string().trim().min(1).optional(),
  placeholder: z.string().trim().min(1).optional(),
  enabled: z.boolean().optional(),
});
export type UpdatePiiItemRequest = z.infer<typeof UpdatePiiItemRequestSchema>;

// DELETE /api/settings/pii/items
export const DeletePiiItemRequestSchema = z.strictObject({
  id: z.string().min(1),
});
export type DeletePiiItemRequest = z.infer<typeof DeletePiiItemRequestSchema>;

// PATCH /api/settings/audit-retention（更新保留天数并立即清理过期日志）
export const UpdateAuditRetentionRequestSchema = z.strictObject({
  audit_retention_days: z.number().int().min(1).max(3650),
});
export type UpdateAuditRetentionRequest = z.infer<typeof UpdateAuditRetentionRequestSchema>;

export type { PiiConfig, PiiMatchType, PiiMode };
