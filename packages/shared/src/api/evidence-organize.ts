import { z } from "zod";
import { EvidenceOrganizeConsentSchema } from "../local-security.js";

/**
 * v3.7 W3（ADR-122 / AC-R13-07 / UI-R13-01 后端真身）：自动整理新笔记持续许可的
 * 设置服务请求/响应契约。前端接线归 W5，本文件只定形状：
 * - 状态回执**脱敏**：只含去向、端点、模型摘要、代次、范围与失效原因，零密钥零令牌；
 * - 开启需本人显式提交当前去向与范围；空范围/未配模型一律 422 拒绝；
 * - 撤销保留原记录仅置 enabled=false（审计可追溯，重开生成新代次）；
 * - 单次明确补跑不改变持续许可（不能据此开启以后自动运行）。
 */

export const EvidenceOrganizeDestinationSchema = z.enum(["local_loopback", "cloud_api"]);
export type EvidenceOrganizeDestination = z.infer<typeof EvidenceOrganizeDestinationSchema>;

/** 开启请求：本机去向必须带规范目录前缀（非空）；云端去向沿用现有 ai_processing 快照。 */
export const EnableEvidenceOrganizeRequestSchema = z.strictObject({
  destination: EvidenceOrganizeDestinationSchema,
  local_dir_prefixes: z.array(z.string()).default([]),
});
export type EnableEvidenceOrganizeRequest = z.infer<typeof EnableEvidenceOrganizeRequestSchema>;

/** 脱敏状态回执（设置页展示；零密钥、零令牌、零原句）。 */
export const EvidenceOrganizeStatusSchema = z.strictObject({
  enabled: z.boolean(),
  /** 持续许可当前是否有效（未开启/失效均 false，原因见 status_reason）。 */
  valid: z.boolean(),
  status_reason: z.string(),
  destination: EvidenceOrganizeDestinationSchema.nullable(),
  endpoint: z.string().nullable(),
  model_digest: z.string().nullable(),
  generation: z.number().int().min(1).nullable(),
  granted_at: z.string().nullable(),
  epoch: z.number().int().min(0),
  consent_epoch: z.number().int().min(0),
  local_dir_prefixes: z.array(z.string()).default([]),
  cloud_dir_prefixes: z.array(z.string()).default([]),
  cloud_doc_ids_count: z.number().int().min(0),
  granted_by: z.string().nullable(),
});
export type EvidenceOrganizeStatus = z.infer<typeof EvidenceOrganizeStatusSchema>;

export const GetEvidenceOrganizeStatusResponseSchema = z.strictObject({
  status: EvidenceOrganizeStatusSchema,
});
export type GetEvidenceOrganizeStatusResponse = z.infer<
  typeof GetEvidenceOrganizeStatusResponseSchema
>;

export const UpdateEvidenceOrganizeResponseSchema = z.strictObject({
  status: EvidenceOrganizeStatusSchema,
});
export type UpdateEvidenceOrganizeResponse = z.infer<typeof UpdateEvidenceOrganizeResponseSchema>;

/** 单次明确补跑请求：显式去向与范围（本机目录前缀非空；云端取当前白名单为上限）。 */
export const RunOnceEvidenceOrganizeRequestSchema = z.strictObject({
  destination: EvidenceOrganizeDestinationSchema,
  local_dir_prefixes: z.array(z.string()).default([]),
});
export type RunOnceEvidenceOrganizeRequest = z.infer<typeof RunOnceEvidenceOrganizeRequestSchema>;

/** 单次明确补跑回执：排队/去重实数 + 脱敏原因（不改变持续许可；与路由返回一致）。 */
export const EvidenceOrganizeRunOnceResponseSchema = z.strictObject({
  queued: z.number().int().min(0),
  deduplicated: z.number().int().min(0),
  reason: z.string(),
});
export type EvidenceOrganizeRunOnceResponse = z.infer<typeof EvidenceOrganizeRunOnceResponseSchema>;

/** 许可记录回传（服务端内部复用；响应里永不原样携带密钥字段——本 Schema 本就无密钥）。 */
export const StoredEvidenceOrganizeConsentSchema = EvidenceOrganizeConsentSchema;
export type StoredEvidenceOrganizeConsent = z.infer<typeof StoredEvidenceOrganizeConsentSchema>;
