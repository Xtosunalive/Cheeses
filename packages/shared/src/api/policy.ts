import { z } from "zod";
import { AccessPolicySchema } from "../entities.js";

/**
 * v1.3 独立访问策略接口契约（ADR-073，契约 07 §2.1/§2.2）：
 * - `GET /api/settings/access-policy`：返回生效态 `access_policy` 与旧库兼容派生标记
 *   `migrated_from_legacy`（前端据此提示用户核对「允许范围」卡并保存一次）；
 * - `PATCH /api/settings/access-policy`：`LocalOwner + Command` 原子更新
 *   `ontology.yaml#access_policy`（VAL-07，同时完成旧库 `domain.ai_accessible` 的原子清理），
 *   同事务重算 `documents.ai_batch_allowed` 与 `concepts.mcp_accessible`。
 */

// GET /api/settings/access-policy
export const GetAccessPolicyResponseSchema = z.strictObject({
  access_policy: AccessPolicySchema,
  /** true 表示当前生效态来自旧库（无 `access_policy` 块）内存保守派生，尚未写盘固化。 */
  migrated_from_legacy: z.boolean(),
  ontology_version: z.number().int().min(1),
});
export type GetAccessPolicyResponse = z.infer<typeof GetAccessPolicyResponseSchema>;

// PATCH /api/settings/access-policy（部分更新：提供的子块整块替换，未提供的保持不变）
export const UpdateAccessPolicyRequestSchema = z.strictObject({
  ai_processing: z
    .strictObject({
      allowed_dir_prefixes: z.array(z.string().trim().min(1)).optional(),
      allowed_doc_ids: z.array(z.string().min(1)).optional(),
    })
    .optional(),
  mcp_exposure: z
    .strictObject({
      allowed_domain_ids: z.array(z.string().min(1)).optional(),
    })
    .optional(),
  passage_exposure: z
    .strictObject({
      enabled: z.boolean().optional(),
      allowed_dir_prefixes: z.array(z.string().trim().min(1)).optional(),
    })
    .optional(),
});
export type UpdateAccessPolicyRequest = z.infer<typeof UpdateAccessPolicyRequestSchema>;

export const UpdateAccessPolicyResponseSchema = z.strictObject({
  access_policy: AccessPolicySchema,
  ontology_version: z.number().int().min(1),
});
export type UpdateAccessPolicyResponse = z.infer<typeof UpdateAccessPolicyResponseSchema>;
