import { type Domain, normalizeTerm } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import { evaluateRiskAction } from "../../../src/core/action-factory.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";

/**
 * v3.0 M23 采纳编排服务镜像单测（governance → assist 单向依赖，Rule 5c）：
 * evaluateRiskAction 跨人 / 跨域路由（create_proposal 派单）、contributor 跨人采纳转
 * Steward 提案（queued=true，载荷原样入提案）、Owner 直行落盘、批量中止计数如实上报。
 */

const LOCAL_OWNER = {
  kind: "user" as const,
  account_id: "local-owner",
  user_id: "local-owner",
  system_role: "owner" as const,
  steward_domain_ids: [],
};

const CONTRIBUTOR = {
  kind: "user" as const,
  account_id: "contributor-1",
  user_id: "contributor-1",
  system_role: "contributor" as const,
  steward_domain_ids: [],
};

function closeStore(store: ReturnType<typeof createApp>["services"]["store"]): void {
  if (store instanceof SqliteFtsReadModelStore) {
    store.close();
  }
}

describe("AssistAdoptionService 采纳编排（TALOS 三态 + 提案管线）", () => {
  it("evaluateRiskAction 路由：dedupe_accept 跨人回落 create_proposal；relation_accept 本人同域直行", () => {
    const domains = [
      {
        id: "d-domain-a",
        name: "域甲",
        description: "",
        color: "sky",
        match_tags: [],
        linked_doc_ids: [],
        linked_dir_prefixes: [],
        steward_user_ids: ["steward-a"],
      },
      {
        id: "d-domain-b",
        name: "域乙",
        description: "",
        color: "sky",
        match_tags: [],
        linked_doc_ids: [],
        linked_dir_prefixes: [],
      },
    ] as unknown as readonly Domain[];
    const crossAuthorDecision = evaluateRiskAction({
      auth: CONTRIBUTOR,
      actionId: "assist.dedupe_accept",
      targetDomainIds: ["d-domain-a", "d-domain-b"],
      domains,
      isCrossAuthor: true,
      isCrossDomain: false,
    });
    expect(crossAuthorDecision.decision).toBe("create_proposal");
    if (crossAuthorDecision.decision === "create_proposal") {
      expect(crossAuthorDecision.assignee_steward_ids).toEqual(["steward-a"]);
    }

    const crossDomainDecision = evaluateRiskAction({
      auth: CONTRIBUTOR,
      actionId: "assist.dedupe_accept",
      targetDomainIds: [],
      domains: [],
      isCrossAuthor: false,
      isCrossDomain: true,
    });
    // 跨域强制降档：非 Steward 成员的直行通道关闭，转 Steward 提案（allow_proposal_fallback=true）
    expect(crossDomainDecision.decision).toBe("create_proposal");

    const otherSameAuthorDecision = evaluateRiskAction({
      auth: CONTRIBUTOR,
      actionId: "assist.dedupe_accept",
      targetDomainIds: ["d-domain-a"],
      domains,
      isSelfOwned: false,
      isCrossAuthor: false,
      isCrossDomain: false,
    });
    // 非本人归属实体即使两端同作者同域，Contributor 亦不得越权直行，必转 Steward 提案
    expect(otherSameAuthorDecision.decision).toBe("create_proposal");

    const selfOwnedDedupe = evaluateRiskAction({
      auth: CONTRIBUTOR,
      actionId: "assist.dedupe_accept",
      targetDomainIds: ["d-domain-a"],
      domains,
      isSelfOwned: true,
      isCrossAuthor: false,
      isCrossDomain: false,
    });
    expect(selfOwnedDedupe.decision).toBe("allow");

    const selfOwnedRelation = evaluateRiskAction({
      auth: CONTRIBUTOR,
      actionId: "assist.relation_accept",
      targetDomainIds: [],
      domains: [],
      isSelfOwned: true,
      isCrossAuthor: false,
      isCrossDomain: false,
    });
    expect(selfOwnedRelation.decision).toBe("allow");
  });

  it("contributor 跨人采纳 → 转 Steward 提案（queued=true）；Owner 直行归并落盘", async () => {
    const vault = createTempVault("cheeses-assist-adoption-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const primary = await services.command.createConcept(
      {
        name: "跨人主概念",
        summary: "主概念简介。",
        key_points: ["要点一"],
        aliases: [],
        tags: [],
        properties: {},
        allow_duplicate_name: true,
      },
      LOCAL_OWNER,
    );
    const secondary = await services.command.createConcept({
      name: "跨人次概念",
      summary: "次概念简介。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    // 以内存投影模拟「另一作者创建的次概念」（仅候选探测与风险路由消费，不动真身）
    const secondaryRuntime = services.store.getConceptById(secondary.concept.id)!;
    services.store.setRuntimeConcept({
      ...secondaryRuntime,
      concept: { ...secondaryRuntime.concept, created_by_user_id: "user-colleague" },
    });

    const request = {
      left_ref_kind: "concept" as const,
      left_ref_id: primary.concept.id,
      right_ref_kind: "concept" as const,
      right_ref_id: secondary.concept.id,
      primary_side: "left" as const,
    };

    // contributor 跨人 → 不允许直行 → 转 Steward 提案（载荷已过单源校验门入库）
    const queued = await services.assistAdoption.acceptDedupe(request, CONTRIBUTOR);
    expect(queued.queued).toBe(true);
    expect(queued.proposal!.action_id).toBe("assist.dedupe_accept");
    expect(queued.proposal!.target_kind).toBe("concept");
    expect(queued.proposal!.target_id).toBe(primary.concept.id);
    expect(queued.proposal!.patch_payload).toMatchObject({
      left_ref_id: primary.concept.id,
      right_ref_id: secondary.concept.id,
    });

    // 提案入库后可在提交人的治理队列检索
    const triaged = services.triageQueue.listProposals(CONTRIBUTOR, { scope: "mine" });
    expect(triaged.items.some((p) => p.proposal_id === queued.proposal!.proposal_id)).toBe(true);

    // Owner 对同一跨人候选：裁决 allow（Owner 兜底 steward）→ 直接落盘归并
    const applied = await services.assistAdoption.acceptDedupe(request, LOCAL_OWNER);
    expect(applied.queued).toBe(false);
    expect(applied.applied_action).toBe("merge_certified_alias");
    expect(applied.primary_concept!.aliases).toContain("跨人次概念");
    closeStore(services.store);
    vault.cleanup();
  });

  it("批量采纳：非歧义双候选全量直行；端点缺失时 404 中止（零静默跳过）", async () => {
    const vault = createTempVault("cheeses-assist-adoption-batch-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const c1 = await services.command.createConcept({
      name: "批量甲",
      summary: "甲的简介。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    const c2 = await services.command.createConcept({
      name: "批量乙",
      summary: "乙的简介。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    // 两个同名 pending（各自与对应概念构成 attach 对；短词 / 跨域均不命中 → 非歧义）
    const evidence = [
      {
        document_id: "doc-ghost",
        relative_path: "notes/ghost.md",
        content_hash: "hash",
        locator: "L1",
        excerpt: "幽灵证据（仅镜像单测用）。",
      },
    ];
    services.store.upsertPendingConcept({
      pending_key: normalizeTerm("批量甲"),
      origin: "wikilink",
      run_id: "",
      name: "批量甲",
      certification: "pending",
      evidence,
    });
    services.store.upsertPendingConcept({
      pending_key: normalizeTerm("批量乙"),
      origin: "wikilink",
      run_id: "",
      name: "批量乙",
      certification: "pending",
      evidence,
    });

    const okBatch = await services.assistAdoption.batchAcceptDedupe(
      [
        {
          left_ref_kind: "concept",
          left_ref_id: c1.concept.id,
          right_ref_kind: "pending",
          right_ref_id: normalizeTerm("批量甲"),
        },
        {
          left_ref_kind: "concept",
          left_ref_id: c2.concept.id,
          right_ref_kind: "pending",
          right_ref_id: normalizeTerm("批量乙"),
        },
      ],
      LOCAL_OWNER,
    );
    expect(okBatch.applied_count).toBe(2);
    expect(okBatch.queued_count).toBe(0);
    expect(services.store.getPendingConcept(normalizeTerm("批量甲"))).toBeUndefined();
    expect(services.store.getPendingConcept(normalizeTerm("批量乙"))).toBeUndefined();

    // 中止路径：第一项端点已不存在（pending 被上一批消费）→ 404 中止并如实报告已完成 0 项
    await expect(
      services.assistAdoption.batchAcceptDedupe(
        [
          {
            left_ref_kind: "concept",
            left_ref_id: c1.concept.id,
            right_ref_kind: "pending",
            right_ref_id: normalizeTerm("批量甲"),
          },
        ],
        LOCAL_OWNER,
      ),
    ).rejects.toMatchObject({ status: 404 });
    closeStore(services.store);
    vault.cleanup();
  });
});
