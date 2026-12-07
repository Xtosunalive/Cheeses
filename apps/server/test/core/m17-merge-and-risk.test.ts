import {
  type AuthContext,
  ChangesSinceQuerySchema,
  ChangesSinceResponseSchema,
  CheesesError,
  CreateChangeProposalRequestSchema,
  type Domain,
  ListProposalsQuerySchema,
  ListProposalsResponseSchema,
  MergeConflictDetailSchema,
  ProposalActionResponseSchema,
  ProposalQueuedResponseSchema,
  ReviewProposalRequestSchema,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import {
  canAccessPendingCandidate,
  canDirectExecuteConceptWrite,
  classifyConceptUpdateRisk,
  evaluateRiskAction,
  isStewardForDomains,
  resolveStewardAssignees,
} from "../../src/core/action-factory.js";
import {
  type InsertChangeProposalInput,
  getChangeProposalById,
  getLatestSystemChangeCursor,
  insertChangeProposal,
  listChangeProposals,
  listSystemChangesSince,
  updateChangeProposalStatus,
} from "../../src/core/collab-sqlite-ops.js";
import { mergeConceptThreeWay } from "../../src/core/merge.js";
import { findRiskPolicyByRoute } from "../../src/core/risk-policy.js";

const OWNER_AUTH: AuthContext = {
  kind: "user",
  account_id: "acc-owner",
  user_id: "user-owner",
  system_role: "owner",
  steward_domain_ids: [],
};

const STEWARD_AUTH: AuthContext = {
  kind: "user",
  account_id: "acc-steward",
  user_id: "user-steward",
  system_role: "contributor",
  steward_domain_ids: ["dom-1"],
};

const CONTRIBUTOR_A: AuthContext = {
  kind: "user",
  account_id: "acc-a",
  user_id: "user-a",
  system_role: "contributor",
  steward_domain_ids: [],
};

const CONTRIBUTOR_B: AuthContext = {
  kind: "user",
  account_id: "acc-b",
  user_id: "user-b",
  system_role: "contributor",
  steward_domain_ids: [],
};

const DOMAINS: Domain[] = [
  {
    id: "dom-1",
    name: "架构域",
    color: "sky",
    match_tags: [],
    linked_doc_ids: [],
    linked_dir_prefixes: [],
    steward_user_ids: ["user-steward"],
  },
  {
    id: "dom-2",
    name: "未指派域",
    color: "teal",
    match_tags: [],
    linked_doc_ids: [],
    linked_dir_prefixes: [],
    steward_user_ids: [],
  },
];

describe("M17 3-Way field-level merge (core/merge.ts & CommandService)", () => {
  it("merges concurrent set additions and disjoint scalar changes losslessly", async () => {
    const vault = createTempVault();
    const { services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
    });
    await services.system.initializeOnBoot();

    const created = await services.command.createConcept(
      {
        name: "分布式事务",
        aliases: ["XA"],
        summary: "跨服务一致性协议",
        key_points: ["两阶段提交"],
        tags: ["架构"],
        properties: { 级别: "核心" },
      },
      CONTRIBUTOR_A,
    );

    const baseSha = created.file_sha256;

    // 协作者 A 基于 baseSha 追加 tags 与新属性
    const resA = await services.command.updateConcept(
      created.concept.id,
      {
        name: "分布式事务",
        aliases: ["XA"],
        summary: "跨服务一致性协议",
        key_points: ["两阶段提交"],
        tags: ["架构", "事务"],
        properties: { 级别: "核心", 协议: "2PC" },
        expected_file_sha256: baseSha,
      },
      CONTRIBUTOR_A,
    );
    expect(resA.concept.tags).toEqual(["架构", "事务"]);

    // 协作者 B 仍基于旧 baseSha 追加 aliases 与 evidence（3-Way 自动合入）
    const resB = await services.command.updateConcept(
      created.concept.id,
      {
        name: "分布式事务",
        aliases: ["XA", "Saga"],
        summary: "跨服务一致性协议",
        key_points: ["两阶段提交"],
        tags: ["架构"],
        properties: { 级别: "核心", 负责人: "架构组" },
        append_evidence: {
          document_id: "doc-1",
          relative_path: "notes/tx.md",
          content_hash: "h1",
          locator: "L10",
          excerpt: "Saga 适合长事务",
        },
        expected_file_sha256: baseSha,
      },
      CONTRIBUTOR_B,
    );

    expect(resB.concept.aliases).toEqual(["XA", "Saga"]);
    expect(resB.concept.tags).toEqual(["架构", "事务"]);
    expect(resB.concept.properties).toEqual({
      级别: "核心",
      协议: "2PC",
      负责人: "架构组",
    });
    expect(resB.concept.evidence).toHaveLength(1);
    services.collab.close();
  });

  it("rejects same-scalar concurrent modification with 409 MERGE_CONFLICT and conflict_fields", async () => {
    const vault = createTempVault();
    const { services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
    });
    await services.system.initializeOnBoot();

    const created = await services.command.createConcept(
      {
        name: "熔断器",
        aliases: [],
        summary: "初始简介",
        key_points: ["失败率阈值"],
        tags: [],
        properties: {},
      },
      CONTRIBUTOR_A,
    );
    const baseSha = created.file_sha256;

    await services.command.updateConcept(
      created.concept.id,
      {
        name: "熔断器",
        summary: "A 修改后的简介",
        key_points: ["失败率阈值"],
        expected_file_sha256: baseSha,
      },
      CONTRIBUTOR_A,
    );

    let thrown: unknown = null;
    try {
      await services.command.updateConcept(
        created.concept.id,
        {
          name: "熔断器",
          summary: "B 修改后的简介",
          key_points: ["失败率阈值"],
          expected_file_sha256: baseSha,
        },
        CONTRIBUTOR_B,
      );
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(CheesesError);
    const ce = thrown as CheesesError;
    expect(ce.status).toBe(409);
    expect(ce.code).toBe("MERGE_CONFLICT");
    expect(ce.details?.map((d) => d.field)).toContain("summary");
    expect(services.store.getConceptById(created.concept.id)?.concept.summary).toBe(
      "A 修改后的简介",
    );
    services.collab.close();
  });

  it("returns 409 BASE_SNAPSHOT_MISSING when base revision falls outside 20-version window", async () => {
    const vault = createTempVault();
    const { services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
    });
    await services.system.initializeOnBoot();

    const created = await services.command.createConcept(
      {
        name: "限流器",
        aliases: [],
        summary: "v0",
        key_points: ["令牌桶"],
        tags: [],
        properties: {},
      },
      OWNER_AUTH,
    );
    const firstSha = created.file_sha256;

    let latestSha = firstSha;
    for (let i = 1; i <= 21; i += 1) {
      const updated = await services.command.updateConcept(
        created.concept.id,
        {
          name: "限流器",
          summary: `v${i}`,
          key_points: ["令牌桶"],
          expected_file_sha256: latestSha,
        },
        OWNER_AUTH,
      );
      latestSha = updated.file_sha256;
    }

    await expect(
      services.command.updateConcept(
        created.concept.id,
        {
          name: "限流器",
          summary: "基于过时快照修改",
          key_points: ["令牌桶"],
          expected_file_sha256: firstSha,
        },
        OWNER_AUTH,
      ),
    ).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT_DISK_MODIFIED",
    });
    services.collab.close();
  });

  it("detects properties key conflicts in pure mergeConceptThreeWay", () => {
    const base = {
      id: "c1",
      domain_ids: ["dom-1"],
      name: "概念A",
      aliases: [],
      summary: "s",
      key_points: ["k1"],
      properties: { owner: "Alice" },
      tags: [],
      evidence: [],
      certification: "certified" as const,
      format_status: "valid" as const,
      note_path: "concepts/c1.md",
      lifecycle: "active" as const,
      ontology_version: 1,
    };
    const current = { ...base, properties: { owner: "Bob" } };
    const result = mergeConceptThreeWay(base, current, {
      properties: { owner: "Carol" },
    });
    expect(result).toEqual({
      conflict: true,
      reason: "FIELD_CONFLICT",
      conflict_fields: ["properties.owner"],
    });
  });
});

describe("M17 TALOS risk policy & action factory", () => {
  it("enforces Owner-only system configs, ADR-094 pending isolation, and Steward proposals", () => {
    // 系统配置仅 Owner（Contributor 直返 403，不建提案）
    const sysDecision = evaluateRiskAction({
      auth: CONTRIBUTOR_A,
      actionId: "domain.create",
    });
    expect(sysDecision.decision).toBe("deny");
    if (sysDecision.decision === "deny") {
      expect(sysDecision.status).toBe(403);
      expect(sysDecision.code).toBe("ROLE_FORBIDDEN");
    }

    // ADR-094 候选隔离：仅作者本人与 Owner 可确认
    expect(
      evaluateRiskAction({
        auth: CONTRIBUTOR_A,
        actionId: "concept.confirm",
        targetOwnerUserId: "user-a",
      }).decision,
    ).toBe("allow");
    expect(
      evaluateRiskAction({
        auth: CONTRIBUTOR_B,
        actionId: "concept.confirm",
        targetOwnerUserId: "user-a",
      }).decision,
    ).toBe("deny");

    // 高风险改定义：Steward/Owner 直行，Contributor 转提案派单到所属域 Steward
    expect(
      evaluateRiskAction({
        auth: STEWARD_AUTH,
        actionId: "concept.update_l3",
        targetDomainIds: ["dom-1"],
        domains: DOMAINS,
      }).decision,
    ).toBe("allow");

    const proposalDecision = evaluateRiskAction({
      auth: CONTRIBUTOR_A,
      actionId: "concept.update_l3",
      targetDomainIds: ["dom-1", "dom-2"],
      domains: DOMAINS,
    });
    expect(proposalDecision.decision).toBe("create_proposal");
    if (proposalDecision.decision === "create_proposal") {
      expect(proposalDecision.assignee_steward_ids).toEqual(["user-steward"]);
    }

    // 同作者归并 L1 直行；跨作者归并对 Contributor 转提案
    expect(
      evaluateRiskAction({
        auth: CONTRIBUTOR_A,
        actionId: "cluster.accept",
        targetDomainIds: ["dom-1"],
        domains: DOMAINS,
        isCrossAuthor: false,
      }).decision,
    ).toBe("allow");
    expect(
      evaluateRiskAction({
        auth: CONTRIBUTOR_A,
        actionId: "cluster.accept",
        targetDomainIds: ["dom-1"],
        domains: DOMAINS,
        isCrossAuthor: true,
      }).decision,
    ).toBe("create_proposal");

    // 未在声明表列出的写端点默认仅 Owner
    const fallbackPolicy = findRiskPolicyByRoute("POST", "/api/unknown/write");
    expect(fallbackPolicy.min_role).toBe("owner");
    expect(fallbackPolicy.risk_tier).toBe("L3");

    // 概念更新分级与直行判定
    expect(
      classifyConceptUpdateRisk(
        { name: "A", summary: "S", key_points: ["K1"] },
        { name: "A", summary: "S", key_points: ["K1"] },
      ),
    ).toBe("L1");
    expect(
      classifyConceptUpdateRisk(
        { name: "A", summary: "S", key_points: ["K1"] },
        { name: "A", summary: "S2", key_points: ["K1"] },
      ),
    ).toBe("L3");
    expect(canDirectExecuteConceptWrite(CONTRIBUTOR_A, "L1", ["dom-1"], DOMAINS)).toBe(true);
    expect(canDirectExecuteConceptWrite(CONTRIBUTOR_A, "L3", ["dom-1"], DOMAINS)).toBe(false);
    expect(canDirectExecuteConceptWrite(STEWARD_AUTH, "L3", ["dom-1"], DOMAINS)).toBe(true);
    expect(isStewardForDomains(STEWARD_AUTH, ["dom-1"], DOMAINS)).toBe(true);
    expect(isStewardForDomains(CONTRIBUTOR_A, ["dom-1"], DOMAINS)).toBe(false);
    expect(resolveStewardAssignees(["dom-2"], DOMAINS, ["user-owner"])).toEqual(["user-owner"]);
    expect(canAccessPendingCandidate(CONTRIBUTOR_A, "user-a")).toBe(true);
    expect(canAccessPendingCandidate(CONTRIBUTOR_B, "user-a")).toBe(false);
    // 无主候选仅 Owner 可见与处理（与 M16 隔离口径一致）
    expect(canAccessPendingCandidate(OWNER_AUTH, null)).toBe(true);
    expect(canAccessPendingCandidate(OWNER_AUTH, undefined)).toBe(true);
    expect(canAccessPendingCandidate(CONTRIBUTOR_A, null)).toBe(false);
    expect(canAccessPendingCandidate(STEWARD_AUTH, undefined)).toBe(false);

    // AI 候选关系：作者本人产出直行，非本人已确认端点对 Contributor 转提案
    expect(
      evaluateRiskAction({
        auth: CONTRIBUTOR_A,
        actionId: "relation.confirm_pending",
        targetDomainIds: ["dom-1"],
        domains: DOMAINS,
        isSelfOwned: true,
      }).decision,
    ).toBe("allow");
    expect(
      evaluateRiskAction({
        auth: CONTRIBUTOR_A,
        actionId: "relation.reject_pending",
        targetDomainIds: ["dom-1"],
        domains: DOMAINS,
        isSelfOwned: true,
      }).decision,
    ).toBe("allow");
    expect(
      evaluateRiskAction({
        auth: CONTRIBUTOR_A,
        actionId: "relation.confirm_pending",
        targetDomainIds: ["dom-1"],
        domains: DOMAINS,
        isSelfOwned: false,
      }).decision,
    ).toBe("create_proposal");
  });

  it("supports change_proposals CRUD, system_change_cursors queries, and shared schemas", () => {
    const vault = createTempVault();
    const { services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
    });

    const proposalInput: InsertChangeProposalInput = {
      targetKind: "concept",
      targetId: "c-1",
      actionId: "concept.update_l3",
      riskTier: "L3",
      submitterUserId: "user-a",
      assigneeStewardIds: ["user-steward"],
      baseFileSha256: "sha-base",
      patchPayload: { summary: "新定义" },
      conflictFields: ["summary"],
    };
    const created = insertChangeProposal(services.collab, proposalInput);

    expect(getChangeProposalById(services.collab, created.proposal_id)?.status).toBe("pending");
    expect(listChangeProposals(services.collab, { scope: "mine", userId: "user-a" })).toHaveLength(
      1,
    );
    expect(
      listChangeProposals(services.collab, { scope: "steward_queue", userId: "user-steward" }),
    ).toHaveLength(1);
    expect(
      listChangeProposals(services.collab, { scope: "steward_queue", userId: "user-b" }),
    ).toHaveLength(0);

    const approved = updateChangeProposalStatus(services.collab, {
      proposalId: created.proposal_id,
      status: "approved",
      reviewerUserId: "user-steward",
      reviewComment: "同意更新",
    });
    expect(approved?.status).toBe("approved");

    const c1 = services.collab.recordSystemChangeCursor({
      family: "concept",
      entityId: "c-1",
      updatedAt: new Date().toISOString(),
    });
    expect(getLatestSystemChangeCursor(services.collab)).toBeGreaterThanOrEqual(c1);
    expect(listSystemChangesSince(services.collab, c1 - 1, 10)).toHaveLength(1);

    // 校验 shared governance API schemas
    expect(
      CreateChangeProposalRequestSchema.parse({
        target_kind: "concept",
        target_id: "c-1",
        action_id: "concept.update_l3",
        patch_payload: { summary: "新定义" },
      }).target_kind,
    ).toBe("concept");
    expect(ReviewProposalRequestSchema.parse({ comment: "OK" }).comment).toBe("OK");
    expect(ListProposalsQuerySchema.parse({ scope: "steward_queue" }).scope).toBe("steward_queue");
    expect(
      ListProposalsResponseSchema.parse({
        items: [created],
        pending_mine_count: 1,
        pending_steward_count: 1,
      }).pending_mine_count,
    ).toBe(1);
    expect(ProposalActionResponseSchema.parse({ proposal: approved }).proposal.status).toBe(
      "approved",
    );
    expect(ProposalQueuedResponseSchema.parse({ queued: true, proposal: created }).queued).toBe(
      true,
    );
    expect(ChangesSinceQuerySchema.parse({ cursor: "0" }).limit).toBe(100);
    expect(
      ChangesSinceResponseSchema.parse({ cursor: 0, latest_cursor: c1, changes: [] }).latest_cursor,
    ).toBe(c1);
    expect(
      MergeConflictDetailSchema.parse({
        conflict_fields: ["summary"],
        base_file_sha256: "a",
        current_file_sha256: "b",
        reason: "FIELD_CONFLICT",
      }).conflict_fields,
    ).toEqual(["summary"]);

    services.collab.close();
  });
});
