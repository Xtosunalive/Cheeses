import type { OrgUserSource, OrgUserStatus } from "@cheeses/shared";

export interface NormalizedDepartmentInput {
  readonly external_ref: string | null;
  readonly name: string;
  readonly parent_external_ref?: string | null;
  readonly parent_name?: string | null;
  readonly parent_dept_id?: string | null;
}

export interface NormalizedOrgUserInput {
  readonly external_ref: string | null;
  readonly employee_code: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly department_external_ref?: string | null;
  readonly department_name?: string | null;
  readonly department_id?: string | null;
  readonly role_title: string;
  readonly email: string;
  readonly phone: string;
  readonly status: OrgUserStatus;
}

export interface NormalizedOrgBatch {
  readonly source: OrgUserSource;
  readonly departments: readonly NormalizedDepartmentInput[];
  readonly users: readonly NormalizedOrgUserInput[];
}

export interface OrgDisambiguationContext {
  readonly department_id?: string | null;
  readonly department_name?: string | null;
  readonly role_title?: string | null;
}
