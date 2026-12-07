import { z } from "zod";

export const AuthModeSchema = z.enum(["required", "disabled_local_only"]);
export type AuthMode = z.infer<typeof AuthModeSchema>;

export const SystemRoleSchema = z.enum(["owner", "contributor"]);
export type SharedSystemRole = z.infer<typeof SystemRoleSchema>;

export const AuthAccountSummarySchema = z.strictObject({
  account_id: z.string().min(1),
  username: z.string().min(1),
  system_role: SystemRoleSchema,
});
export type AuthAccountSummary = z.infer<typeof AuthAccountSummarySchema>;

export const AuthUserSummarySchema = z.strictObject({
  user_id: z.string().min(1),
  name: z.string().min(1),
  department_id: z.string().nullable(),
  department_name: z.string().optional(),
  role_title: z.string(),
  email: z.string(),
});
export type AuthUserSummary = z.infer<typeof AuthUserSummarySchema>;

export const AuthStatusResponseSchema = z.strictObject({
  auth_mode: AuthModeSchema,
  authenticated: z.boolean(),
  needs_bootstrap: z.boolean(),
  oidc_enabled: z.boolean(),
  account: AuthAccountSummarySchema.nullable(),
  user: AuthUserSummarySchema.nullable(),
  steward_domain_ids: z.array(z.string()),
});
export type AuthStatusResponse = z.infer<typeof AuthStatusResponseSchema>;

export const BootstrapOwnerRequestSchema = z.strictObject({
  bootstrap_token: z.string().trim().min(1, "请填写初始化引导口令"),
  username: z
    .string()
    .trim()
    .min(2, "用户名至少 2 个字符")
    .max(64)
    .regex(/^[a-zA-Z0-9._-]+$/, "用户名仅支持字母、数字、点、下划线与连字符"),
  password: z.string().min(8, "密码至少 8 位").max(128),
  name: z.string().trim().min(1, "请填写姓名").max(64),
  email: z.string().trim().email("邮箱格式不正确").optional().or(z.literal("")),
});
export type BootstrapOwnerRequest = z.infer<typeof BootstrapOwnerRequestSchema>;

export const LoginRequestSchema = z.strictObject({
  username: z.string().trim().min(1, "请输入用户名"),
  password: z.string().min(1, "请输入密码"),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const AuthSessionResponseSchema = z.strictObject({
  ok: z.literal(true),
  account: AuthAccountSummarySchema,
  user: AuthUserSummarySchema,
  steward_domain_ids: z.array(z.string()),
});
export type AuthSessionResponse = z.infer<typeof AuthSessionResponseSchema>;
