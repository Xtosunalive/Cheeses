import {
  API_PATHS,
  AuditChainVerifyResponseSchema,
  AuditLogsResponseSchema,
  AuthSessionResponseSchema,
  CheckAnswerableResponseSchema,
  ConceptDetailResponseSchema,
  ConceptWriteResponseSchema,
  ListDomainsResponseSchema,
  ListOrgUsersResponseSchema,
  OrgSyncResponseSchema,
  ProposalActionResponseSchema,
  ProposalQueuedResponseSchema,
  PutDomainStewardsResponseSchema,
  apiPathHelpers,
} from "../../packages/shared/src/index.js";
import { ApiClient, buildAuthModeExtraEnv, openCollabSqlite } from "./api-e2e-context.js";
import { expect, test } from "./browser-helpers.js";
import { type IsolatedServerHandle, createIsolatedVault, startIsolatedServer } from "./fixtures.js";

/**
 * v2.1 M19 端到端审计追溯套件（契约 07 §2.5 / ADR-099，与 Server 侧 api 级测试互补——
 * 本套件走真实端口 + 真实 collab.sqlite / index.sqlite 落盘）：
 * - ARE `EFFECT_AUDIT`：多角色（Owner / Contributor / 域 Steward）分别执行 L1 与 L3 动作后，
 *   逐字段核对 `hash_audit_entries` 的 `actor_user_id / actor_role / action_id / risk_tier / outcome`
 *   与发起操作的 actor / 授权角色域 / 风险档一致（Steward 授权来自域维护者指派，system_role 仍为
 *   contributor），非维护者越权审批 403，`GET /api/audit/chain/verify` 全链校验 `valid: true`；
 * - ARE `CORRELATION`：带 `X-Request-Id` 的请求回传同值响应头，`hash_audit_entries.detail_summary`
 *   按约定前缀 `corr=<id>；` 落链，一次会落 `ai_audit_logs` 的 MCP 试测调用（POST
 *   `/api/mcp/check-answerable`）后，`GET /api/audit/logs?correlation_id=<同值>` 仅返回该链条目。
 */

interface HashAuditEntryRow {
  seq: number;
  actor_user_id: string;
  actor_role: string;
  action_id: string;
  risk_tier: string;
  target_ref: string;
  outcome: string;
  detail_summary: string;
}

/** 只读打开隔离库 collab.sqlite，取指定动作 + actor 的最新哈希审计条目（e2e 落盘自查先例同 m16/m18）。 */
function latestAuditEntry(
  vaultDir: string,
  actionId: string,
  actorUserId: string,
): HashAuditEntryRow {
  const db = openCollabSqlite(vaultDir, true);
  try {
    const row = db
      .prepare(
        "SELECT seq, actor_user_id, actor_role, action_id, risk_tier, target_ref, outcome, detail_summary FROM hash_audit_entries WHERE action_id = ? AND actor_user_id = ? ORDER BY seq DESC LIMIT 1",
      )
      .get(actionId, actorUserId) as HashAuditEntryRow | undefined;
    expect(
      row,
      `应存在 action_id=${actionId} 且 actor=${actorUserId} 的哈希审计条目`,
    ).toBeDefined();
    return row as HashAuditEntryRow;
  } finally {
    db.close();
  }
}

async function loginApiAs(
  baseUrl: string,
  vault: Pick<{ dir: string }, "dir">,
  username: string,
  password: string,
): Promise<ApiClient> {
  const client = new ApiClient(baseUrl, vault as { dir: string; realDir: string });
  await client.expectSuccess(
    "POST",
    API_PATHS.AUTH_LOGIN,
    AuthSessionResponseSchema,
    { username, password },
    [200],
    { captureSetCookie: true },
  );
  return client;
}

test.describe("cheeses v2.1 M19 E2E（多角色审计追溯与关联 ID 闭环）", () => {
  test("L1/L3 多角色哈希审计逐字段核对 + 全链校验 + X-Request-Id 关联链闭环", async () => {
    test.setTimeout(150_000);
    const bootstrapToken = "e2e-m19-bootstrap-token";
    const vault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });
    let server: IsolatedServerHandle | undefined;

    try {
      server = await startIsolatedServer({
        vaultDir: vault.dir,
        extraEnv: buildAuthModeExtraEnv({ authMode: "required", bootstrapToken }),
      });

      // =====================================================================
      // 0. 引导 Owner、同步组织人员（Alice / Steward）、建账号、建域并指派 Steward
      // =====================================================================
      const ownerApi = new ApiClient(server.baseUrl, vault);
      const booted = await ownerApi.expectSuccess(
        "POST",
        API_PATHS.AUTH_BOOTSTRAP_OWNER,
        AuthSessionResponseSchema,
        {
          bootstrap_token: bootstrapToken,
          username: "owner",
          password: "OwnerPass123!",
          name: "主理人",
          email: "owner@example.com",
        },
        [200, 201],
        { captureSetCookie: true },
      );
      const ownerUserId = booted.user.user_id;

      const csvPayload = [
        "external_ref,employee_code,name,aliases,department,role_title,email,phone,status",
        "emp-alice,E901,Alice,,平台组,工程师,alice@example.com,13800138901,active",
        "emp-steward,E903,Steward,,架构组,域维护者,steward@example.com,13800138903,active",
      ].join("\n");
      await ownerApi.expectSuccess("POST", API_PATHS.ORG_SYNC, OrgSyncResponseSchema, {
        format: "csv",
        payload: csvPayload,
      });

      const usersRes = await ownerApi.expectSuccess(
        "GET",
        API_PATHS.ORG_USERS,
        ListOrgUsersResponseSchema,
      );
      const aliceUserId = usersRes.users.find((u) => u.name === "Alice")?.user_id;
      const stewardUserId = usersRes.users.find((u) => u.name === "Steward")?.user_id;
      expect(aliceUserId).toBeDefined();
      expect(stewardUserId).toBeDefined();

      await ownerApi.request("POST", API_PATHS.ORG_ACCOUNTS, {
        user_id: aliceUserId,
        username: "alice",
        password: "AlicePass123!",
        system_role: "contributor",
      });
      await ownerApi.request("POST", API_PATHS.ORG_ACCOUNTS, {
        user_id: stewardUserId,
        username: "steward",
        password: "StewardPass123!",
        system_role: "contributor",
      });

      await ownerApi.request("POST", API_PATHS.DOMAINS, {
        name: "审计追溯域",
        color: "sky",
        description: "M19 审计追溯测试知识域",
        match_tags: ["审计"],
      });
      const domainsList = await ownerApi.expectSuccess(
        "GET",
        API_PATHS.DOMAINS,
        ListDomainsResponseSchema,
      );
      const domain = domainsList.domains.find((d) => d.name === "审计追溯域");
      expect(domain).toBeDefined();
      const stewardAssign = await ownerApi.expectSuccess(
        "PUT",
        apiPathHelpers.domainStewards(domain!.id),
        PutDomainStewardsResponseSchema,
        { steward_user_ids: [stewardUserId] },
      );
      expect(stewardAssign.domain.steward_user_ids).toContain(stewardUserId);

      const aliceApi = await loginApiAs(server.baseUrl, vault, "alice", "AlicePass123!");
      const stewardApi = await loginApiAs(server.baseUrl, vault, "steward", "StewardPass123!");

      // =====================================================================
      // 1. L1 直写（Owner）：POST /api/concepts 携带 X-Request-Id，逐字段核对审计条目
      // =====================================================================
      const l1RequestId = "e2e-m19-req-l1-owner";
      const l1CreateRes = await ownerApi.request(
        "POST",
        API_PATHS.CONCEPTS,
        {
          name: "审计追溯概念",
          aliases: ["AuditTerm"],
          summary: "用于多角色哈希审计追溯验证的基线定义。",
          key_points: ["基线要点"],
          tags: ["基线标签"],
          domain_ids: [domain!.id],
        },
        { headers: { "X-Request-Id": l1RequestId } },
      );
      expect([200, 201]).toContain(l1CreateRes.status);
      const l1Parsed = ConceptWriteResponseSchema.safeParse(l1CreateRes.json);
      expect(l1Parsed.success).toBe(true);
      const conceptId = (l1Parsed.data as { concept: { id: string } }).concept.id;
      // 契约 07 §2.5：X-Request-Id 原样回传响应头
      expect(l1CreateRes.headers?.get("x-request-id") ?? null).toBe(l1RequestId);

      const l1Entry = latestAuditEntry(vault.dir, "concept.create", ownerUserId);
      expect(l1Entry.actor_role).toBe("owner");
      expect(l1Entry.risk_tier).toBe("L1");
      expect(l1Entry.outcome).toBe("ok");
      // target_ref 由概念修订解析为新建概念 UUID（command-audit resolvedTarget 语义）
      expect(l1Entry.target_ref).toBe(conceptId);
      // 契约 07 §2.5：hash_audit_entries 零 DDL，关联 ID 按约定前缀写入 detail_summary
      expect(l1Entry.detail_summary.startsWith(`corr=${l1RequestId}；`)).toBe(true);

      // =====================================================================
      // 2. L1 直写（Contributor 追加标签）：PATCH 仅追加 -> 200 直改，审计 L1
      // =====================================================================
      const detailAfterCreate = await ownerApi.expectSuccess(
        "GET",
        apiPathHelpers.conceptById(conceptId),
        ConceptDetailResponseSchema,
      );
      const aliceL1Res = await aliceApi.expectSuccess(
        "PATCH",
        apiPathHelpers.conceptById(conceptId),
        ConceptWriteResponseSchema,
        {
          name: detailAfterCreate.concept.name,
          aliases: detailAfterCreate.concept.aliases,
          summary: detailAfterCreate.concept.summary,
          key_points: detailAfterCreate.concept.key_points,
          tags: [...detailAfterCreate.concept.tags, "追加标签"],
          expected_file_sha256: detailAfterCreate.file_sha256,
        },
        [200],
      );
      expect(aliceL1Res.concept.tags).toContain("追加标签");

      const l1ContributorEntry = latestAuditEntry(vault.dir, "concept.update", aliceUserId!);
      expect(l1ContributorEntry.actor_role).toBe("contributor");
      expect(l1ContributorEntry.risk_tier).toBe("L1");
      expect(l1ContributorEntry.outcome).toBe("ok");
      expect(l1ContributorEntry.target_ref).toBe(conceptId);

      // =====================================================================
      // 3. L3（Contributor 修改正式定义 -> 202 转提案）：governance.proposal_create 入链
      // =====================================================================
      const detailBeforeL3 = await aliceApi.expectSuccess(
        "GET",
        apiPathHelpers.conceptById(conceptId),
        ConceptDetailResponseSchema,
      );
      const l3QueuedRes = await aliceApi.expectSuccess(
        "PATCH",
        apiPathHelpers.conceptById(conceptId),
        ProposalQueuedResponseSchema,
        {
          name: detailBeforeL3.concept.name,
          aliases: detailBeforeL3.concept.aliases,
          summary: "Alice 提案修订后的正式定义",
          key_points: ["修订要点"],
          tags: detailBeforeL3.concept.tags,
          expected_file_sha256: detailBeforeL3.file_sha256,
        },
        [202],
      );
      expect(l3QueuedRes.queued).toBe(true);
      expect(l3QueuedRes.proposal.status).toBe("pending");
      expect(l3QueuedRes.proposal.risk_tier).toBe("L3");
      expect(l3QueuedRes.proposal.action_id).toBe("concept.update_l3");
      expect(l3QueuedRes.proposal.assignee_steward_ids).toContain(stewardUserId);
      const proposalId = l3QueuedRes.proposal.proposal_id;

      const proposalCreateEntry = latestAuditEntry(
        vault.dir,
        "governance.proposal_create",
        aliceUserId!,
      );
      expect(proposalCreateEntry.actor_role).toBe("contributor");
      expect(proposalCreateEntry.risk_tier).toBe("L3");
      expect(proposalCreateEntry.outcome).toBe("ok");
      expect(proposalCreateEntry.target_ref).toBe(proposalId);

      // =====================================================================
      // 4. 授权角色域门禁：非维护者（Alice）越权审批 403；域 Steward 单签批准落盘
      //    （Steward 授权来自域维护者指派，system_role 保持 contributor）
      // =====================================================================
      await aliceApi.expectError(
        "POST",
        apiPathHelpers.governanceProposalApprove(proposalId),
        403,
        { comment: "非维护者越权审批" },
      );

      const approveRes = await stewardApi.expectSuccess(
        "POST",
        apiPathHelpers.governanceProposalApprove(proposalId),
        ProposalActionResponseSchema,
        { comment: "M19 审计追溯批准" },
      );
      expect(approveRes.proposal.status).toBe("approved");
      expect(approveRes.applied_concept?.summary).toBe("Alice 提案修订后的正式定义");

      const approveEntry = latestAuditEntry(
        vault.dir,
        "governance.proposal_approve",
        stewardUserId!,
      );
      expect(approveEntry.actor_role).toBe("contributor");
      expect(approveEntry.risk_tier).toBe("L3");
      expect(approveEntry.outcome).toBe("ok");
      expect(approveEntry.target_ref).toBe(proposalId);

      // =====================================================================
      // 5. 全链哈希校验（ARE EFFECT_AUDIT 收口）
      // =====================================================================
      const chainVerify = await ownerApi.expectSuccess(
        "GET",
        API_PATHS.AUDIT_CHAIN_VERIFY,
        AuditChainVerifyResponseSchema,
      );
      expect(chainVerify.valid).toBe(true);

      // =====================================================================
      // 6. ARE CORRELATION 闭环：带 X-Request-Id 调用会落 ai_audit_logs 的 MCP 试测接口，
      //    再以同值 correlation_id 查询审计流水，仅返回该链条目
      // =====================================================================
      const corrRequestId = "e2e-m19-corr-answerable";
      const checkRes = await ownerApi.request(
        "POST",
        API_PATHS.MCP_CHECK_ANSWERABLE,
        { question: "审计追溯概念是什么" },
        { headers: { "X-Request-Id": corrRequestId } },
      );
      expect(checkRes.status).toBe(200);
      expect(
        CheckAnswerableResponseSchema.safeParse(checkRes.json).success,
        `可答性试测响应体不符合契约: ${checkRes.rawText.slice(0, 200)}`,
      ).toBe(true);
      expect(checkRes.headers?.get("x-request-id") ?? null).toBe(corrRequestId);

      const filteredLogs = await ownerApi.expectSuccess(
        "GET",
        `${API_PATHS.AUDIT_LOGS}?correlation_id=${corrRequestId}&limit=50`,
        AuditLogsResponseSchema,
      );
      expect(
        filteredLogs.items.length,
        `按关联 ID 应至少查到 1 条流水（实际 total=${filteredLogs.total}）`,
      ).toBeGreaterThanOrEqual(1);
      for (const item of filteredLogs.items) {
        expect(item.correlation_id).toBe(corrRequestId);
      }
      expect(
        filteredLogs.items.some(
          (item) =>
            item.category === "mcp_query" &&
            item.operation === "check_answerable" &&
            item.actor === "LocalOwner",
        ),
        "该关联链条目应包含本次 check_answerable 的 mcp_query 流水",
      ).toBe(true);
    } finally {
      await server?.stop();
      vault.cleanup();
    }
  });
});
