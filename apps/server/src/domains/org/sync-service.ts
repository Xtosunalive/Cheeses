import crypto from "node:crypto";
import {
  type AccountSummary,
  type AuthContext,
  CheesesError,
  type CreateAccountRequest,
  type ListOrgDepartmentsResponse,
  type ListOrgUsersResponse,
  type OrgDepartment,
  type OrgSyncRequest,
  type OrgSyncResponse,
  type OrgUser,
  type OrgUserSource,
  type OrgUserStatus,
  type UpdateAccountRequest,
  getActorRole,
  getActorUserId,
  isOwnerAuth,
} from "@cheeses/shared";
import type { AuditChainManager } from "../../core/audit-chain.js";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import { parseJsonStringArray } from "../../core/json-helpers.js";
import type { LocalSecurityManager } from "../../core/local-security.js";
import { validateNoDepartmentCycle } from "../../core/validator-v2.js";
import {
  type RawAccountRow,
  createOrgAccount,
  mapAccountRow,
  updateOrgAccount,
} from "./account-service.js";
import { parseCsvOrgPayload, parseJsonOrgPayload } from "./csv-json-adapter.js";
import { syncOrgDirectoryPiiProjection } from "./pii-projection.js";
import { parseScimOrgPayload } from "./scim-push-adapter.js";
import type {
  NormalizedDepartmentInput,
  NormalizedOrgBatch,
  NormalizedOrgUserInput,
} from "./types.js";

export interface OrgServiceOptions {
  readonly collab: CollabSqliteEngine;
  readonly auditChain: AuditChainManager;
  readonly localSecurity: LocalSecurityManager;
  readonly onUsersDisabled?: (disabledUserIds: readonly string[]) => Promise<void> | void;
}

interface RawUserRow {
  user_id: string;
  external_ref: string | null;
  employee_code: string;
  name: string;
  aliases_json: string;
  department_id: string | null;
  department_name: string | null;
  role_title: string;
  email: string;
  phone: string;
  status: OrgUserStatus;
  source: OrgUserSource;
  updated_at: string;
}

function assertOwnerRole(auth: AuthContext): void {
  if (!isOwnerAuth(auth)) {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "该操作仅限系统所有者（Owner）执行。");
  }
}

/**
 * 组织主数据与账号服务（ADR-089 / Rule 3：物理零 Command 导入，纯 collab.sqlite 单事务写 + 哈希链）。
 */
export class OrgService {
  private readonly collab: CollabSqliteEngine;
  private readonly auditChain: AuditChainManager;
  private readonly localSecurity: LocalSecurityManager;
  private readonly onUsersDisabled?: (disabledUserIds: readonly string[]) => Promise<void> | void;

  constructor(options: OrgServiceOptions) {
    this.collab = options.collab;
    this.auditChain = options.auditChain;
    this.localSecurity = options.localSecurity;
    this.onUsersDisabled = options.onUsersDisabled;
  }

  listUsers(): ListOrgUsersResponse {
    const userRows = this.collab.db
      .prepare(
        `SELECT u.*, d.name AS department_name
         FROM org_users u
         LEFT JOIN org_departments d ON d.dept_id = u.department_id
         ORDER BY u.name ASC, u.user_id ASC`,
      )
      .all() as RawUserRow[];

    const accountRows = this.collab.db
      .prepare(
        `SELECT account_id, user_id, username, system_role, oidc_subject, status, created_at
         FROM accounts
         ORDER BY created_at ASC`,
      )
      .all() as RawAccountRow[];

    const users: OrgUser[] = userRows.map((row) => ({
      user_id: row.user_id,
      external_ref: row.external_ref,
      employee_code: row.employee_code,
      name: row.name,
      // v3.2 #65-E：aliases_json 解析兜底收敛 core/json-helpers（非法 JSON 回退空数组并出
      // 结构化告警，不再静默吞错）。
      aliases: parseJsonStringArray(row.aliases_json, "org_user_aliases_json"),
      department_id: row.department_id,
      ...(row.department_name ? { department_name: row.department_name } : {}),
      role_title: row.role_title,
      email: row.email,
      phone: row.phone,
      status: row.status,
      source: row.source,
      updated_at: row.updated_at,
    }));

    return { users, accounts: accountRows.map(mapAccountRow) };
  }

  listDepartments(): ListOrgDepartmentsResponse {
    const departments = this.collab.db
      .prepare(
        "SELECT dept_id, name, parent_dept_id, external_ref, synced_at FROM org_departments ORDER BY name ASC",
      )
      .all() as OrgDepartment[];
    return { departments };
  }

  async syncOrganization(input: OrgSyncRequest, auth: AuthContext): Promise<OrgSyncResponse> {
    assertOwnerRole(auth);
    const batch = this.parseBatch(input);
    const now = new Date().toISOString();

    let syncedDepartments = 0;
    let syncedUsers = 0;
    const disabledUserIds: string[] = [];
    let auditHead: { seq: number; entryHash: string } | null = null;

    const runSyncTx = this.collab.db.transaction(() => {
      const deptIdByRef = new Map<string, string>();
      const deptIdByName = new Map<string, string>();

      for (const existing of this.listDepartments().departments) {
        if (existing.external_ref) deptIdByRef.set(existing.external_ref, existing.dept_id);
        deptIdByName.set(existing.name, existing.dept_id);
      }

      for (const dept of batch.departments) {
        const deptId = this.upsertDepartment(dept, deptIdByRef, deptIdByName, now);
        if (dept.external_ref) deptIdByRef.set(dept.external_ref, deptId);
        deptIdByName.set(dept.name, deptId);
        syncedDepartments += 1;
      }

      for (const dept of batch.departments) {
        const resolvedParentId = this.resolveParentDeptId(dept, deptIdByRef, deptIdByName);
        if (resolvedParentId !== undefined) {
          const selfId = dept.external_ref
            ? deptIdByRef.get(dept.external_ref)
            : deptIdByName.get(dept.name);
          if (selfId) {
            this.collab.db
              .prepare("UPDATE org_departments SET parent_dept_id = ? WHERE dept_id = ?")
              .run(resolvedParentId, selfId);
          }
        }
      }

      const allDepts = this.collab.db
        .prepare("SELECT dept_id, parent_dept_id FROM org_departments")
        .all() as { dept_id: string; parent_dept_id: string | null }[];
      validateNoDepartmentCycle(allDepts);

      for (const user of batch.users) {
        const outcome = this.upsertUser(user, batch.source, deptIdByRef, deptIdByName, now);
        syncedUsers += 1;
        if (outcome.newlyDisabled) {
          disabledUserIds.push(outcome.userId);
        }
      }

      auditHead = this.auditChain.appendEntryInCurrentTx({
        actorUserId: getActorUserId(auth),
        actorRole: getActorRole(auth),
        actionId: "org.sync",
        riskTier: "L3",
        targetRef: batch.source,
        outcome: "ok",
        detailSummary: `format=${input.format}, depts=${syncedDepartments}, users=${syncedUsers}, disabled=${disabledUserIds.length}`,
        createdAt: now,
      });
      this.collab.recordSystemChangeCursor({ family: "org", entityId: "sync", updatedAt: now });
    });

    runSyncTx();
    if (auditHead) {
      const head = auditHead as { seq: number; entryHash: string };
      this.auditChain.flushExternalAnchor(head.seq, head.entryHash);
    }

    if (disabledUserIds.length > 0 && this.onUsersDisabled) {
      await this.onUsersDisabled(disabledUserIds);
    }

    const { users } = this.listUsers();
    const derivedItems = syncOrgDirectoryPiiProjection(this.localSecurity, users);

    return {
      synced_departments: syncedDepartments,
      synced_users: syncedUsers,
      disabled_users: disabledUserIds.length,
      pii_derived_count: derivedItems.length,
    };
  }

  createAccount(input: CreateAccountRequest, auth: AuthContext): AccountSummary {
    assertOwnerRole(auth);
    return createOrgAccount(this.collab, this.auditChain, input, auth);
  }

  updateAccount(accountId: string, input: UpdateAccountRequest, auth: AuthContext): AccountSummary {
    assertOwnerRole(auth);
    return updateOrgAccount(this.collab, this.auditChain, accountId, input, auth);
  }

  private parseBatch(input: OrgSyncRequest): NormalizedOrgBatch {
    if (input.format === "csv") return parseCsvOrgPayload(input.payload);
    if (input.format === "json") return parseJsonOrgPayload(input.payload);
    return parseScimOrgPayload(input.payload);
  }

  private upsertDepartment(
    dept: NormalizedDepartmentInput,
    deptIdByRef: Map<string, string>,
    deptIdByName: Map<string, string>,
    now: string,
  ): string {
    const existingByRef = dept.external_ref ? deptIdByRef.get(dept.external_ref) : undefined;
    const existingByName = !dept.external_ref ? deptIdByName.get(dept.name) : undefined;
    const existingId = existingByRef ?? existingByName;
    if (existingId) {
      this.collab.db
        .prepare("UPDATE org_departments SET name = ?, synced_at = ? WHERE dept_id = ?")
        .run(dept.name, now, existingId);
      return existingId;
    }
    const newId = crypto.randomUUID();
    this.collab.db
      .prepare(
        `INSERT INTO org_departments (dept_id, name, parent_dept_id, external_ref, synced_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(newId, dept.name, dept.parent_dept_id ?? null, dept.external_ref, now);
    return newId;
  }

  private resolveParentDeptId(
    dept: NormalizedDepartmentInput,
    deptIdByRef: Map<string, string>,
    deptIdByName: Map<string, string>,
  ): string | null | undefined {
    if (dept.parent_dept_id !== undefined && dept.parent_dept_id !== null) {
      return dept.parent_dept_id;
    }
    if (dept.parent_external_ref) {
      return deptIdByRef.get(dept.parent_external_ref) ?? null;
    }
    if (dept.parent_name) {
      return deptIdByName.get(dept.parent_name) ?? null;
    }
    return undefined;
  }

  private upsertUser(
    user: NormalizedOrgUserInput,
    source: OrgUserSource,
    deptIdByRef: Map<string, string>,
    deptIdByName: Map<string, string>,
    now: string,
  ): { userId: string; newlyDisabled: boolean } {
    const departmentId =
      user.department_id ??
      (user.department_external_ref ? deptIdByRef.get(user.department_external_ref) : undefined) ??
      (user.department_name ? deptIdByName.get(user.department_name) : undefined) ??
      null;

    const existing = this.findExistingUser(user);
    if (existing) {
      const newlyDisabled = existing.status === "active" && user.status === "disabled";
      this.collab.db
        .prepare(
          `UPDATE org_users
           SET external_ref = COALESCE(?, external_ref), employee_code = ?, name = ?,
               aliases_json = ?, department_id = ?, role_title = ?, email = ?,
               phone = ?, status = ?, source = ?, updated_at = ?
           WHERE user_id = ?`,
        )
        .run(
          user.external_ref,
          user.employee_code,
          user.name,
          JSON.stringify(user.aliases),
          departmentId,
          user.role_title,
          user.email,
          user.phone,
          user.status,
          source,
          now,
          existing.user_id,
        );
      return { userId: existing.user_id, newlyDisabled };
    }

    const userId = crypto.randomUUID();
    this.collab.db
      .prepare(
        `INSERT INTO org_users (
           user_id, external_ref, employee_code, name, aliases_json, department_id,
           role_title, email, phone, status, source, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        userId,
        user.external_ref,
        user.employee_code,
        user.name,
        JSON.stringify(user.aliases),
        departmentId,
        user.role_title,
        user.email,
        user.phone,
        user.status,
        source,
        now,
      );
    return { userId, newlyDisabled: user.status === "disabled" };
  }

  private findExistingUser(
    user: NormalizedOrgUserInput,
  ): { user_id: string; status: OrgUserStatus } | undefined {
    if (user.external_ref) {
      const byRef = this.collab.db
        .prepare("SELECT user_id, status FROM org_users WHERE external_ref = ?")
        .get(user.external_ref) as { user_id: string; status: OrgUserStatus } | undefined;
      if (byRef) return byRef;
    }
    if (user.employee_code) {
      const byCode = this.collab.db
        .prepare("SELECT user_id, status FROM org_users WHERE employee_code = ?")
        .get(user.employee_code) as { user_id: string; status: OrgUserStatus } | undefined;
      if (byCode) return byCode;
    }
    if (user.email) {
      const byEmail = this.collab.db
        .prepare("SELECT user_id, status FROM org_users WHERE lower(trim(email)) = ?")
        .get(user.email.trim().toLowerCase()) as
        | { user_id: string; status: OrgUserStatus }
        | undefined;
      if (byEmail) return byEmail;
    }
    return undefined;
  }
}
