import { z } from "zod";
import { SystemRoleSchema } from "./auth.js";

export const OrgUserStatusSchema = z.enum(["active", "disabled"]);
export type OrgUserStatus = z.infer<typeof OrgUserStatusSchema>;

export const OrgUserSourceSchema = z.enum(["local", "scim", "csv", "json_push"]);
export type OrgUserSource = z.infer<typeof OrgUserSourceSchema>;

export const OrgDepartmentSchema = z.strictObject({
  dept_id: z.string().min(1),
  name: z.string().min(1),
  parent_dept_id: z.string().nullable(),
  external_ref: z.string().nullable(),
  synced_at: z.string().min(1),
});
export type OrgDepartment = z.infer<typeof OrgDepartmentSchema>;

export const OrgUserSchema = z.strictObject({
  user_id: z.string().min(1),
  external_ref: z.string().nullable(),
  employee_code: z.string(),
  name: z.string().min(1),
  aliases: z.array(z.string()),
  department_id: z.string().nullable(),
  department_name: z.string().optional(),
  role_title: z.string(),
  email: z.string(),
  phone: z.string(),
  status: OrgUserStatusSchema,
  source: OrgUserSourceSchema,
  updated_at: z.string().min(1),
});
export type OrgUser = z.infer<typeof OrgUserSchema>;

export const AccountSummarySchema = z.strictObject({
  account_id: z.string().min(1),
  user_id: z.string().min(1),
  username: z.string().min(1),
  system_role: SystemRoleSchema,
  oidc_subject: z.string().nullable(),
  status: OrgUserStatusSchema,
  created_at: z.string().min(1),
});
export type AccountSummary = z.infer<typeof AccountSummarySchema>;

export const OrgSyncFormatSchema = z.enum(["csv", "json", "scim"]);
export type OrgSyncFormat = z.infer<typeof OrgSyncFormatSchema>;

export const OrgSyncRequestSchema = z.strictObject({
  format: OrgSyncFormatSchema,
  payload: z.union([z.string().min(1), z.record(z.string(), z.unknown()), z.array(z.unknown())]),
});
export type OrgSyncRequest = z.infer<typeof OrgSyncRequestSchema>;

export const OrgSyncResponseSchema = z.strictObject({
  synced_departments: z.number().int().min(0),
  synced_users: z.number().int().min(0),
  disabled_users: z.number().int().min(0),
  pii_derived_count: z.number().int().min(0),
});
export type OrgSyncResponse = z.infer<typeof OrgSyncResponseSchema>;

export const CreateAccountRequestSchema = z.strictObject({
  user_id: z.string().trim().min(1),
  username: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-zA-Z0-9._-]+$/, "用户名仅支持字母、数字、点、下划线与连字符"),
  password: z.string().min(8).max(128),
  system_role: SystemRoleSchema.default("contributor"),
});
export type CreateAccountRequest = z.infer<typeof CreateAccountRequestSchema>;

export const UpdateAccountRequestSchema = z.strictObject({
  system_role: SystemRoleSchema.optional(),
  status: OrgUserStatusSchema.optional(),
  password: z.string().min(8).max(128).optional(),
  oidc_subject: z.string().trim().min(1).nullable().optional(),
  bind_email: z.string().trim().email("邮箱格式不正确").optional(),
});
export type UpdateAccountRequest = z.infer<typeof UpdateAccountRequestSchema>;

export const ListOrgUsersResponseSchema = z.strictObject({
  users: z.array(OrgUserSchema),
  accounts: z.array(AccountSummarySchema),
});
export type ListOrgUsersResponse = z.infer<typeof ListOrgUsersResponseSchema>;

export const ListOrgDepartmentsResponseSchema = z.strictObject({
  departments: z.array(OrgDepartmentSchema),
});
export type ListOrgDepartmentsResponse = z.infer<typeof ListOrgDepartmentsResponseSchema>;
