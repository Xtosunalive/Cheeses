import { z } from "zod";

/**
 * v3.8 W4：原段直达 MCP 暴露策略（`ontology.yaml#access_policy.passage_exposure`）。
 * 默认关闭且白名单全空（Fail-Closed）；启用后按 `allowed_dir_prefixes` 前缀放行原段检索与上下文读取。
 */
export const PassageExposurePolicySchema = z.strictObject({
  enabled: z.boolean().default(false),
  allowed_dir_prefixes: z.array(z.string().min(1)).default([]),
});

export type PassageExposurePolicy = z.infer<typeof PassageExposurePolicySchema>;

export const DEFAULT_PASSAGE_EXPOSURE_POLICY: PassageExposurePolicy = {
  enabled: false,
  allowed_dir_prefixes: [],
};
