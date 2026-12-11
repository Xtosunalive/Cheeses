import fs from "node:fs";
import path from "node:path";
import { LOCAL_OWNER_AUTH_CONTEXT } from "@cheeses/shared";
import { describe, expect, it, vi } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { AuditChainManager } from "../../../src/core/audit-chain.js";
import { CollabSqliteEngine } from "../../../src/core/collab-sqlite-ops.js";
import { LocalSecurityManager } from "../../../src/core/local-security.js";
import { PiiGuard } from "../../../src/domains/ai/pii-guard.js";
import {
  OrgService,
  disambiguateUsersByName,
  formatAuthorDisplayLabel,
} from "../../../src/domains/org/index.js";

function setupOrgEnv() {
  const vault = createTempVault();
  const collab = CollabSqliteEngine.open(vault.realDir);
  const auditChain = new AuditChainManager(vault.realDir, collab.db);
  const localSecurity = new LocalSecurityManager(vault.realDir);
  const onUsersDisabled = vi.fn();
  const orgService = new OrgService({
    collab,
    auditChain,
    localSecurity,
    onUsersDisabled,
  });
  return { vault, collab, auditChain, localSecurity, orgService, onUsersDisabled };
}

describe("OrgService & PII projection & disambiguation (v2.0 M15)", () => {
  it("syncs CSV idempotently, derives org_directory PII items, and redacts/restores via PiiGuard", async () => {
    const { vault, collab, auditChain, localSecurity, orgService } = setupOrgEnv();
    try {
      const csv = [
        "external_ref,employee_code,name,aliases,department,role_title,email,phone,status",
        "emp-1,E001,李明,大明|服务,研发部,架构师,liming@example.com,13800138001,active",
        "emp-2,E002,张伟,伟,产品部,产品经理,zhangwei@example.com,13800138002,active",
      ].join("\n");

      const first = await orgService.syncOrganization(
        { format: "csv", payload: csv },
        LOCAL_OWNER_AUTH_CONTEXT,
      );
      expect(first.synced_users).toBe(2);
      expect(first.synced_departments).toBe(2);

      // 幂等重导不重复建人
      const second = await orgService.syncOrganization(
        { format: "csv", payload: csv },
        LOCAL_OWNER_AUTH_CONTEXT,
      );
      expect(second.synced_users).toBe(2);
      const { users, accounts } = orgService.listUsers();
      expect(users).toHaveLength(2);
      expect(accounts).toHaveLength(0);

      // 验证停用词 "服务" 与单字花名 "伟" 未被派生为 PII，"大明" 与 "李明" 已派生
      const piiItems = localSecurity.getPiiConfig().org_directory_items ?? [];
      const patterns = piiItems.map((i) => i.pattern);
      expect(patterns).toContain("李明");
      expect(patterns).toContain("大明");
      expect(patterns).toContain("13800138001");
      expect(patterns).not.toContain("服务");
      expect(patterns).not.toContain("伟");

      const secStat = fs.statSync(path.join(vault.realDir, ".cheeses", "local-security.json"));
      if (process.platform !== "win32") {
        expect(secStat.mode & 0o777).toBe(0o600);
      } else {
        expect(secStat.isFile()).toBe(true);
      }

      const guard = new PiiGuard(localSecurity);
      const decision = guard.guard(
        "请大明联系 13800138001 确认架构。",
        "https://api.openai.com/v1",
      );
      expect(decision.action).toBe("redact");
      expect(decision.text).not.toContain("大明");
      expect(decision.text).not.toContain("13800138001");
      expect(guard.restore(decision.text, decision.restore_map)).toBe(
        "请大明联系 13800138001 确认架构。",
      );

      expect(auditChain.verifyChain().valid).toBe(true);
    } finally {
      collab.close();
    }
  });

  it("falls back to an empty alias list (with a structured warn) when a stored aliases_json row is malformed (#65-E json-helpers convergence)", () => {
    const { collab, orgService } = setupOrgEnv();
    try {
      const insertUser = collab.db.prepare(
        `INSERT INTO org_users (
           user_id, external_ref, employee_code, name, aliases_json, department_id,
           role_title, email, phone, status, source, updated_at
         ) VALUES (?, ?, ?, ?, ?, NULL, '', '', '', 'active', 'local', ?)`,
      );
      insertUser.run(
        "u-bad-json",
        "ref-bad",
        "E900",
        "坏数据",
        "{not-valid-json",
        new Date().toISOString(),
      );
      insertUser.run("u-empty", "ref-empty", "E901", "空别名", "[]", new Date().toISOString());

      const { users } = orgService.listUsers();
      const badRow = users.find((user) => user.user_id === "u-bad-json");
      const emptyRow = users.find((user) => user.user_id === "u-empty");
      // 非法 JSON 兜底为空数组（不再静默：core/json-helpers 已出结构化告警）
      expect(badRow?.aliases).toEqual([]);
      expect(emptyRow?.aliases).toEqual([]);
      expect(users).toHaveLength(2);
    } finally {
      collab.close();
    }
  });

  it("supports SCIM push, rejects department cycles (VAL-11), and notifies on disabled users", async () => {
    const { collab, orgService, onUsersDisabled } = setupOrgEnv();
    try {
      const scimPayload = {
        Resources: [
          {
            schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
            externalId: "scim-u1",
            userName: "wangfang",
            displayName: "王芳",
            nickName: "芳芳",
            title: "数据工程师",
            active: true,
            emails: [{ value: "wangfang@example.com", primary: true }],
            "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User": {
              department: "数据部",
              employeeNumber: "E100",
            },
          },
        ],
      };

      const res1 = await orgService.syncOrganization(
        { format: "scim", payload: scimPayload },
        LOCAL_OWNER_AUTH_CONTEXT,
      );
      expect(res1.synced_users).toBe(1);
      expect(res1.disabled_users).toBe(0);

      // 停用该人员
      const disabledPayload = {
        Resources: [{ ...scimPayload.Resources[0], active: false }],
      };
      const res2 = await orgService.syncOrganization(
        { format: "scim", payload: disabledPayload },
        LOCAL_OWNER_AUTH_CONTEXT,
      );
      expect(res2.disabled_users).toBe(1);
      expect(onUsersDisabled).toHaveBeenCalledTimes(1);

      // 部门成环校验 VAL-11
      await expect(
        orgService.syncOrganization(
          {
            format: "json",
            payload: {
              departments: [
                { external_ref: "d-a", name: "部门A", parent_external_ref: "d-b" },
                { external_ref: "d-b", name: "部门B", parent_external_ref: "d-a" },
              ],
              users: [],
            },
          },
          LOCAL_OWNER_AUTH_CONTEXT,
        ),
      ).rejects.toMatchObject({ status: 422 });
    } finally {
      collab.close();
    }
  });

  it("manages accounts with LAST_OWNER_LOCKED (409) and disambiguates duplicate names", async () => {
    const { collab, auditChain, orgService } = setupOrgEnv();
    try {
      await orgService.syncOrganization(
        {
          format: "json",
          payload: {
            users: [
              {
                external_ref: "u1",
                name: "陈晨",
                department: "研发部",
                role_title: "后端工程师",
                email: "chen1@example.com",
              },
              {
                external_ref: "u2",
                name: "陈晨",
                department: "市场部",
                role_title: "市场专员",
                email: "chen2@example.com",
              },
            ],
          },
        },
        LOCAL_OWNER_AUTH_CONTEXT,
      );

      const { users } = orgService.listUsers();
      const disambiguated = disambiguateUsersByName(users, "陈晨", { department_name: "市场部" });
      expect(disambiguated).toHaveLength(2);
      expect(disambiguated[0]!.user.email).toBe("chen2@example.com");
      expect(formatAuthorDisplayLabel(disambiguated[0]!.user)).toBe("陈晨（市场部 · 市场专员）");

      const ownerAcc = orgService.createAccount(
        {
          user_id: users[0]!.user_id,
          username: "chenchen_owner",
          password: "Password123!",
          system_role: "owner",
        },
        LOCAL_OWNER_AUTH_CONTEXT,
      );
      expect(ownerAcc.system_role).toBe("owner");

      // 唯一 Owner 不可降级或停用 -> 409 LAST_OWNER_LOCKED
      expect(() =>
        orgService.updateAccount(
          ownerAcc.account_id,
          { system_role: "contributor" },
          LOCAL_OWNER_AUTH_CONTEXT,
        ),
      ).toThrowError(/所有者/);

      const secondAcc = orgService.createAccount(
        {
          user_id: users[1]!.user_id,
          username: "chenchen_contrib",
          password: "Password123!",
          system_role: "contributor",
        },
        LOCAL_OWNER_AUTH_CONTEXT,
      );
      const promoted = orgService.updateAccount(
        secondAcc.account_id,
        { system_role: "owner", oidc_subject: "sub-chen-2" },
        LOCAL_OWNER_AUTH_CONTEXT,
      );
      expect(promoted.system_role).toBe("owner");
      expect(promoted.oidc_subject).toBe("sub-chen-2");
      expect(auditChain.verifyChain().valid).toBe(true);
    } finally {
      collab.close();
    }
  });
});
