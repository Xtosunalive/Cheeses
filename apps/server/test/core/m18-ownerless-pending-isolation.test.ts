import fs from "node:fs";
import { API_PATHS, type AuthContext, apiPathHelpers } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir, createTempVault } from "../../../../vitest.setup.js";
import { type AppType, createApp } from "../../src/app.js";
import { canAccessPendingCandidate } from "../../src/core/action-factory.js";

/**
 * M18 无主候选「作者自理」防越权回归（已确认裁决口径，契约 07 §4.3 / ADR-094）：
 * - a. `canAccessPendingCandidate` 对无主候选（ownerUserId 空）对普通成员恒 false；
 * - b. 非 Owner 对无主 pending 候选关系 confirm/reject → 403/404（不建提案、零副作用），
 *      且列表层对普通成员不可见（防「凭编号越权处理」回潮）；
 * - c. Owner 可 L1 直行确认无主 pending 候选关系；
 * - d. 作者本人可 L1 直行确认/驳回本人材料产出的候选关系（回归锁）。
 * 全部跑在 `os.tmpdir()` 隔离 vault + required 认证模式（真实登录态）。
 */

const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const MEMBER_A_AUTH: AuthContext = {
  kind: "user",
  account_id: "acc-a",
  user_id: "user-a",
  system_role: "contributor",
  steward_domain_ids: [],
};
const MEMBER_B_AUTH: AuthContext = { ...MEMBER_A_AUTH, account_id: "acc-b", user_id: "user-b" };
const OWNER_AUTH: AuthContext = {
  kind: "user",
  account_id: "acc-owner",
  user_id: "user-owner",
  system_role: "owner",
  steward_domain_ids: [],
};

function jsonPost(path: string, cookie: string, body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(body),
  };
}

async function loginAs(app: AppType, username: string): Promise<string> {
  const res = await app.request(API_PATHS.AUTH_LOGIN, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password: "Password123!" }),
  });
  expect(res.status).toBe(200);
  return res.headers.get("set-cookie")!.split(";")[0]!;
}

describe("无主候选作者自理边界（ADR-094 已裁决口径回归锁）", () => {
  it("locks canAccessPendingCandidate for ownerless candidates (unit layer)", () => {
    expect(canAccessPendingCandidate(MEMBER_A_AUTH, null)).toBe(false);
    expect(canAccessPendingCandidate(MEMBER_A_AUTH, undefined)).toBe(false);
    expect(canAccessPendingCandidate(MEMBER_B_AUTH, "")).toBe(false);
    expect(canAccessPendingCandidate(OWNER_AUTH, null)).toBe(true);
    expect(canAccessPendingCandidate(MEMBER_A_AUTH, "user-a")).toBe(true);
    expect(canAccessPendingCandidate(MEMBER_B_AUTH, "user-a")).toBe(false);
  });

  it("enforces ownerless pending-relation isolation over HTTP: invisible to members, 403 on direct id handling, Owner L1 passes, self-owned author L1 passes", async () => {
    const vault = createTempVault("cheeses-m18-ownerless-");
    tmpDirs.push(vault.dir);
    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "required",
      bootstrapToken: "m18-test-bootstrap",
    });
    await services.system.initializeOnBoot();

    // — 引导 Owner 与两名成员账号 —
    const boot = await app.request(
      API_PATHS.AUTH_BOOTSTRAP_OWNER,
      jsonPost(API_PATHS.AUTH_BOOTSTRAP_OWNER, "", {
        bootstrap_token: "m18-test-bootstrap",
        username: "owner1",
        password: "Password123!",
        name: "主管理员",
      }),
    );
    expect(boot.status).toBe(200);
    const ownerCookie = boot.headers.get("set-cookie")!.split(";")[0]!;

    const sync = await app.request(
      API_PATHS.ORG_SYNC,
      jsonPost(API_PATHS.ORG_SYNC, ownerCookie, {
        format: "json",
        payload: {
          users: [
            { external_ref: "u-a", name: "成员甲", department: "研发部", role_title: "架构师" },
            { external_ref: "u-b", name: "成员乙", department: "财务部", role_title: "会计" },
          ],
        },
      }),
    );
    expect(sync.status).toBe(200);
    const usersJson = (await (
      await app.request(API_PATHS.ORG_USERS, { headers: { cookie: ownerCookie } })
    ).json()) as { users: Array<{ user_id: string; name: string }> };
    const userA = usersJson.users.find((u) => u.name === "成员甲")!;
    const userB = usersJson.users.find((u) => u.name === "成员乙")!;
    for (const [user, username] of [
      [userA, "membera"],
      [userB, "memberb"],
    ] as const) {
      const created = await app.request(
        API_PATHS.ORG_ACCOUNTS,
        jsonPost(API_PATHS.ORG_ACCOUNTS, ownerCookie, {
          user_id: user.user_id,
          username,
          password: "Password123!",
          system_role: "contributor",
        }),
      );
      expect(created.status).toBe(200);
    }
    const cookieA = await loginAs(app, "membera");
    const cookieB = await loginAs(app, "memberb");

    // — 真实笔记 + 已确认概念 —
    fs.mkdirSync(`${vault.realDir}/notes`, { recursive: true });
    fs.writeFileSync(
      `${vault.realDir}/notes/m18.md`,
      "# M18 笔记\n\n熔断器依赖健康检查。\n",
      "utf8",
    );
    await services.documents.scanLibrary();
    const doc = services.store.listDocuments()[0]!;
    const evidence = [
      {
        document_id: doc.document.id,
        relative_path: doc.document.relative_path,
        content_hash: doc.document.content_hash,
        locator: "L3",
        excerpt: "熔断器依赖健康检查。",
      },
    ];
    const breaker = await services.ontology.createConcept({
      name: "熔断器",
      aliases: [],
      summary: "下游故障率超标时快速失败的保护模式。",
      key_points: ["阻止级联雪崩"],
      tags: [],
      properties: {},
      evidence,
    });

    const seedPending = (pendingKey: string, ownerUserId: string | null) =>
      services.store.upsertPendingConcept({
        pending_key: pendingKey,
        origin: "llm_discovery",
        run_id: "run-m18",
        name: pendingKey,
        certification: "pending",
        draft_summary: `${pendingKey}的草稿简介。`,
        draft_key_points: ["草稿要点"],
        draft_properties: {},
        owner_user_id: ownerUserId,
        evidence,
      });
    seedPending("健康检查甲", userA.user_id); // 作者甲的材料产出
    seedPending("自拒端点甲", userA.user_id);
    seedPending("无主概念一", null);
    seedPending("无主概念二", null);

    const seedRelation = (pendingRelId: string, targetKey: string, relationType: string) =>
      services.store.insertPendingRelation({
        pending_rel_id: pendingRelId,
        run_id: "run-m18",
        source_ref_kind: "concept",
        source_ref: breaker.concept.id,
        source_name: "熔断器",
        target_ref_kind: "pending",
        target_ref: targetKey,
        target_name: targetKey,
        relation_type: relationType,
        rationale: "同篇材料的语义关联。",
        evidence,
        created_at: new Date().toISOString(),
      });
    seedRelation("pr-self-confirm", "健康检查甲", "DEPENDS_ON");
    seedRelation("pr-self-reject", "自拒端点甲", "PAIRS_WITH");
    services.store.insertPendingRelation({
      pending_rel_id: "pr-ownerless",
      run_id: "run-m18",
      source_ref_kind: "pending",
      source_ref: "无主概念一",
      source_name: "无主概念一",
      target_ref_kind: "pending",
      target_ref: "无主概念二",
      target_name: "无主概念二",
      relation_type: "RELATED_TO",
      rationale: "无主材料间的语义关联。",
      evidence,
      created_at: new Date().toISOString(),
    });

    const proposalCount = () =>
      (
        services.collab.db.prepare("SELECT COUNT(*) AS n FROM change_proposals").get() as {
          n: number;
        }
      ).n;
    const pendingRelationIds = () =>
      services.store.listPendingRelations().map((r) => r.pending_rel_id);

    // — b. 列表层：无主候选对普通成员不可见 —
    const listB = (await (
      await app.request(API_PATHS.RELATIONS_PENDING, { headers: { cookie: cookieB } })
    ).json()) as { total: number; items: Array<{ pending_rel_id: string }> };
    expect(listB.items.map((item) => item.pending_rel_id)).not.toContain("pr-ownerless");
    const listOwner = (await (
      await app.request(API_PATHS.RELATIONS_PENDING, { headers: { cookie: ownerCookie } })
    ).json()) as { total: number; items: Array<{ pending_rel_id: string }> };
    expect(listOwner.items.map((item) => item.pending_rel_id)).toContain("pr-ownerless");

    // — b. 处理层：成员乙凭编号越权 → 403/404，不建提案、零副作用 —
    const sideEffectsBefore = {
      proposals: proposalCount(),
      relations: services.store.listRelations().length,
      pendingIds: pendingRelationIds(),
    };
    const confirmB = await app.request(
      apiPathHelpers.relationPendingConfirm("pr-ownerless"),
      jsonPost(apiPathHelpers.relationPendingConfirm("pr-ownerless"), cookieB, {}),
    );
    expect([403, 404]).toContain(confirmB.status);
    const rejectB = await app.request(apiPathHelpers.relationPendingReject("pr-ownerless"), {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieB },
      body: "{}",
    });
    expect([403, 404]).toContain(rejectB.status);
    expect(proposalCount()).toBe(sideEffectsBefore.proposals);
    expect(services.store.listRelations().length).toBe(sideEffectsBefore.relations);
    expect(pendingRelationIds()).toEqual(sideEffectsBefore.pendingIds);
    expect(services.store.getPendingRelation("pr-ownerless")).not.toBeNull();

    // — d. 作者本人 L1 直行确认/驳回本人材料产出的候选关系 —
    const confirmA = await app.request(
      apiPathHelpers.relationPendingConfirm("pr-self-confirm"),
      jsonPost(apiPathHelpers.relationPendingConfirm("pr-self-confirm"), cookieA, {
        cascade_confirm_endpoints: true,
      }),
    );
    expect(confirmA.status).toBe(200);
    const confirmABody = (await confirmA.json()) as {
      relation: { relation_type: string };
      confirmed_concepts?: Array<{ name: string }>;
    };
    expect(confirmABody.relation.relation_type).toBe("DEPENDS_ON");
    expect(confirmABody.confirmed_concepts?.map((c) => c.name)).toEqual(["健康检查甲"]);

    const rejectA = await app.request(apiPathHelpers.relationPendingReject("pr-self-reject"), {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: "{}",
    });
    expect(rejectA.status).toBe(200);
    expect(services.store.getPendingRelation("pr-self-reject")).toBeNull();

    // — c. Owner L1 直行确认无主 pending 候选关系（端点联动确认落默认域） —
    const confirmOwner = await app.request(
      apiPathHelpers.relationPendingConfirm("pr-ownerless"),
      jsonPost(apiPathHelpers.relationPendingConfirm("pr-ownerless"), ownerCookie, {
        cascade_confirm_endpoints: true,
      }),
    );
    expect(confirmOwner.status).toBe(200);
    expect(services.store.getPendingRelation("pr-ownerless")).toBeNull();
    expect(services.store.getPendingConcept("无主概念一")).toBeUndefined();
    expect(services.store.getPendingConcept("无主概念二")).toBeUndefined();
    expect(services.store.listRelations().length).toBe(2);
    expect(proposalCount()).toBe(sideEffectsBefore.proposals);

    services.collab.close();
  });
});
