import { API_PATHS, PENDING_PROPOSAL_TTL_DAYS } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { insertChangeProposal } from "../../src/core/collab-sqlite-ops.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * v2.1 M19 生命周期惰性过期 API 级测试（ARE `DRAFT_LIFECYCLE` / ADR-099，契约 06 §5.6）：
 * - 队列 / 详情读取触发惰性判定：超龄 `pending` 提案置 `expired`（补 `resolved_at`）；
 * - `expired` 不入 Steward 审阅队列与「待我审批」计数；提交人「我的申请」可见过期态；
 * - 对 `expired` 提案 approve / reject / withdraw 一律 409 `PROPOSAL_INVALID_STATE`
 *   （沿既有提案状态校验路径，零新增错误码）；新鲜 pending 不受影响仍可裁决；
 * - 惰性清扫实际回收时补一条 `lifecycle.sweep` 审计（幂等，二次读取零新审计）。
 * 全程 `os.tmpdir()` 隔离 vault + 无端口 `app.request`。
 */

function extractCookie(res: Response): string {
  const raw = res.headers.get("set-cookie");
  if (!raw) throw new Error("Missing set-cookie header");
  return raw.split(";")[0]!;
}

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

describe("v2.1 M19: 挂起提案读取时惰性过期（契约 06 §5.6）", () => {
  it("队列读取触发惰性过期：expired 不入 Steward 队列与待审计数、mine 可见过期态、裁决返 PROPOSAL_INVALID_STATE", async () => {
    const vault = createTempVault("cheeses-m19-expiry-");
    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "required",
      bootstrapToken: "m19-boot-token",
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();

    try {
      const bootRes = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          bootstrap_token: "m19-boot-token",
          username: "alice",
          password: "Password123!",
          name: "Alice Owner",
        }),
      });
      expect(bootRes.status).toBe(200);
      const ownerCookie = extractCookie(bootRes);
      const ownerId = services.collab.getPrimaryOwnerUserId();
      expect(ownerId).toBeTruthy();

      // 造数：一条超龄 pending（TTL+2 天）与一条新鲜 pending（同为 owner 提交）。
      const proposalInput = {
        targetKind: "concept" as const,
        targetId: "c-expiry-target",
        actionId: "concept.update",
        riskTier: "L3" as const,
        submitterUserId: ownerId!,
        assigneeStewardIds: [] as string[],
        patchPayload: { summary: "M19 过期判定夹具" },
      };
      insertChangeProposal(services.collab, {
        ...proposalInput,
        proposalId: "p-stale-m19",
        createdAt: daysAgoIso(PENDING_PROPOSAL_TTL_DAYS + 2),
      });
      insertChangeProposal(services.collab, { ...proposalInput, proposalId: "p-fresh-m19" });

      const countSweepAudits = (): number =>
        (
          services.collab.db
            .prepare(
              "SELECT COUNT(*) AS n FROM hash_audit_entries WHERE action_id = 'lifecycle.sweep'",
            )
            .get() as { n: number }
        ).n;

      // 1) 队列读取触发惰性过期：Steward 审阅队列与「待我审批」计数不含 expired。
      const stewardRes = await app.request(
        `${API_PATHS.GOVERNANCE_PROPOSALS}?scope=steward_queue`,
        { headers: { cookie: ownerCookie } },
      );
      expect(stewardRes.status).toBe(200);
      const steward = (await stewardRes.json()) as {
        items: Array<{ proposal_id: string; status: string }>;
        pending_steward_count: number;
        pending_mine_count: number;
      };
      expect(steward.items.map((p) => p.proposal_id)).toEqual(["p-fresh-m19"]);
      expect(steward.pending_steward_count).toBe(1);
      expect(steward.pending_mine_count).toBe(1);

      // 2) 「我的申请」可见 expired 态（含 resolved_at 补齐）。
      const mineRes = await app.request(`${API_PATHS.GOVERNANCE_PROPOSALS}?scope=mine`, {
        headers: { cookie: ownerCookie },
      });
      expect(mineRes.status).toBe(200);
      const mine = (await mineRes.json()) as {
        items: Array<{ proposal_id: string; status: string; resolved_at: string | null }>;
      };
      const staleMine = mine.items.find((p) => p.proposal_id === "p-stale-m19");
      expect(staleMine?.status).toBe("expired");
      expect(staleMine?.resolved_at).not.toBeNull();

      // 3) 详情读取同口径：expired 可见（提交人本人）。
      const detailRes = await app.request(
        API_PATHS.GOVERNANCE_PROPOSAL_BY_ID.replace(":id", "p-stale-m19"),
        { headers: { cookie: ownerCookie } },
      );
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as { proposal: { status: string } };
      expect(detail.proposal.status).toBe("expired");

      // 4) 惰性清扫实际回收时补一条 lifecycle.sweep 审计（活动流 + 哈希链）。
      expect(countSweepAudits()).toBe(1);
      const activity = services.collab.db
        .prepare(
          "SELECT event_type, actor_user_id FROM activity_events WHERE payload_json LIKE '%p-stale-m19%'",
        )
        .all() as Array<{ event_type: string; actor_user_id: string }>;
      expect(activity).toHaveLength(1);
      expect(activity[0]?.event_type).toBe("proposal.expired");
      expect(activity[0]?.actor_user_id).toBe("system");
      expect(services.auditChain.verifyChain().valid).toBe(true);

      // 5) 对 expired 提案裁决一律 409 PROPOSAL_INVALID_STATE（零新增错误码）。
      for (const action of ["approve", "reject", "withdraw"] as const) {
        const res = await app.request(`/api/governance/proposals/p-stale-m19/${action}`, {
          method: "POST",
          headers: { cookie: ownerCookie },
        });
        expect(res.status).toBe(409);
        const body = (await res.json()) as { error: { code: string } };
        expect(body.error.code).toBe("PROPOSAL_INVALID_STATE");
      }

      // 6) 新鲜 pending 不受惰性清扫影响，仍可正常裁决（reject 不执行目标写，安全收口）。
      const rejectFreshRes = await app.request("/api/governance/proposals/p-fresh-m19/reject", {
        method: "POST",
        headers: { cookie: ownerCookie },
      });
      expect(rejectFreshRes.status).toBe(200);
      const rejected = (await rejectFreshRes.json()) as { proposal: { status: string } };
      expect(rejected.proposal.status).toBe("rejected");

      // 7) 幂等：二次队列读取零新回收、零新审计条目。
      const againRes = await app.request(`${API_PATHS.GOVERNANCE_PROPOSALS}?scope=steward_queue`, {
        headers: { cookie: ownerCookie },
      });
      expect(againRes.status).toBe(200);
      expect(countSweepAudits()).toBe(1);
      expect(services.auditChain.verifyChain().valid).toBe(true);
    } finally {
      services.collab.close();
      if (services.store instanceof SqliteFtsReadModelStore) {
        services.store.close();
      }
    }
  });
});
