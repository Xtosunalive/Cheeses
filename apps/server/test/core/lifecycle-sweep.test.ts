import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PENDING_PROPOSAL_TTL_DAYS, WIKI_DRAFT_TTL_DAYS } from "@cheeses/shared";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { runStartupLifecycleSweep } from "../../src/boot/lifecycle-sweep.js";
import { AuditChainManager } from "../../src/core/audit-chain.js";
import {
  CollabSqliteEngine,
  insertChangeProposal,
  updateChangeProposalStatus,
} from "../../src/core/collab-sqlite-ops.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * 生命周期回收单测（v2.1 M19 / ARE `DRAFT_LIFECYCLE` / `ADR-099`，契约 06 §5.6）：
 * - `wiki_drafts` TTL 14 天：到期整行清退、新草稿写入时同步清扫、未到期零误伤；
 * - 挂起 `change_proposals` TTL 30 天：启动清扫置 `expired` + 补 `resolved_at`（零 DDL）、
 *   逐条落 `activity_events` 与 `governance` 游标、终态（approved）一律不回收；
 * - 清扫实际回收条目时以 `system` 身份入哈希审计链（`lifecycle.sweep`）且全链校验通过，
 *   无回收零噪声；清扫幂等（二次运行不再产生新回收与审计条目）。
 * 全部夹具跑 `os.tmpdir()`。
 */

const openStores: SqliteFtsReadModelStore[] = [];
const openCollabs: CollabSqliteEngine[] = [];
const tmpDirs: string[] = [];

afterEach(() => {
  for (const store of openStores.splice(0)) {
    store.close();
  }
  for (const collab of openCollabs.splice(0)) {
    collab.close();
  }
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-lifecycle-"));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

function backdateWikiDraft(vault: string, draftId: string, createdAtIso: string): void {
  const raw = new Database(path.join(vault, ".cheeses", "index.sqlite"));
  try {
    raw
      .prepare("UPDATE wiki_drafts SET created_at = ? WHERE draft_id = ?")
      .run(createdAtIso, draftId);
  } finally {
    raw.close();
  }
}

describe("生命周期回收（契约 06 §5.6 / ARE DRAFT_LIFECYCLE）", () => {
  it("wiki_drafts 按 14 天 TTL 清退：启动清扫、写入时清扫、未到期保留", async () => {
    const vault = makeVault();
    const store = new SqliteFtsReadModelStore(vault);
    openStores.push(store);
    const baseDraft = {
      run_id: "run-1",
      draft_markdown: "草稿正文",
      draft_sha256: `sha256:${"d".repeat(64)}`,
      base_file_sha256: `sha256:${"e".repeat(64)}`,
      suggested_mode: "fill" as const,
      created_at: new Date().toISOString(),
    };
    store.upsertWikiDraft({ ...baseDraft, draft_id: "draft-old", concept_id: "c-old" });
    backdateWikiDraft(vault, "draft-old", daysAgoIso(WIKI_DRAFT_TTL_DAYS + 5));

    expect(store.purgeExpiredWikiDrafts(WIKI_DRAFT_TTL_DAYS)).toBe(1);
    expect(store.getWikiDraft("draft-old")).toBeNull();

    // 写入时同步清扫：超龄草稿在新草稿落库时被一并清退。
    store.upsertWikiDraft({ ...baseDraft, draft_id: "draft-aged", concept_id: "c-aged" });
    backdateWikiDraft(vault, "draft-aged", daysAgoIso(WIKI_DRAFT_TTL_DAYS + 1));
    store.upsertWikiDraft({ ...baseDraft, draft_id: "draft-fresh", concept_id: "c-fresh" });
    expect(store.getWikiDraft("draft-aged")).toBeNull();
    expect(store.getWikiDraft("draft-fresh")).not.toBeNull();
  });

  it("挂起提案 30 天过期：expired + resolved_at + 活动流/游标/审计链，终态不回收", async () => {
    const vault = makeVault();
    const store = new SqliteFtsReadModelStore(vault);
    openStores.push(store);
    const collab = CollabSqliteEngine.open(vault);
    openCollabs.push(collab);
    const auditChain = new AuditChainManager(vault, collab);

    const proposalInput = {
      targetKind: "concept" as const,
      targetId: "c-exp",
      actionId: "concept.update",
      riskTier: "L3" as const,
      submitterUserId: "u-1",
      assigneeStewardIds: ["steward-1"],
      patchPayload: { summary: "更新" },
    };
    insertChangeProposal(collab, {
      ...proposalInput,
      proposalId: "p-stale",
      createdAt: daysAgoIso(PENDING_PROPOSAL_TTL_DAYS + 3),
    });
    insertChangeProposal(collab, { ...proposalInput, proposalId: "p-fresh" });
    const approved = insertChangeProposal(collab, {
      ...proposalInput,
      proposalId: "p-approved",
      createdAt: daysAgoIso(PENDING_PROPOSAL_TTL_DAYS + 10),
    });
    updateChangeProposalStatus(collab, { proposalId: approved.proposal_id, status: "approved" });

    const sweep = await runStartupLifecycleSweep({ store, collab, auditChain });

    expect(sweep.expiredProposals.map((p) => p.proposal_id)).toEqual(["p-stale"]);
    expect(sweep.purgedWikiDrafts).toBe(0);
    const stale = collab.db
      .prepare("SELECT status, resolved_at FROM change_proposals WHERE proposal_id = 'p-stale'")
      .get() as { status: string; resolved_at: string | null };
    expect(stale.status).toBe("expired");
    expect(stale.resolved_at).not.toBeNull();
    const fresh = collab.db
      .prepare("SELECT status FROM change_proposals WHERE proposal_id = 'p-fresh'")
      .get() as { status: string };
    expect(fresh.status).toBe("pending");
    const approvedAfter = collab.db
      .prepare("SELECT status FROM change_proposals WHERE proposal_id = 'p-approved'")
      .get() as { status: string };
    expect(approvedAfter.status).toBe("approved");

    const activity = collab.db
      .prepare(
        "SELECT event_type, actor_user_id FROM activity_events WHERE payload_json LIKE '%p-stale%'",
      )
      .all() as Array<{ event_type: string; actor_user_id: string }>;
    expect(activity).toHaveLength(1);
    expect(activity[0]?.event_type).toBe("proposal.expired");
    expect(activity[0]?.actor_user_id).toBe("system");

    const cursor = collab.db
      .prepare("SELECT family, entity_id FROM system_change_cursors WHERE entity_id = 'p-stale'")
      .get() as { family: string; entity_id: string } | undefined;
    expect(cursor?.family).toBe("governance");

    const auditRow = collab.db
      .prepare(
        "SELECT actor_user_id, actor_role, action_id, outcome, detail_summary FROM hash_audit_entries WHERE action_id = 'lifecycle.sweep'",
      )
      .get() as
      | { actor_user_id: string; actor_role: string; detail_summary: string; outcome: string }
      | undefined;
    expect(auditRow).toBeDefined();
    expect(auditRow?.actor_user_id).toBe("system");
    expect(auditRow?.actor_role).toBe("system");
    expect(auditRow?.detail_summary).toContain("1");
    expect(auditChain.verifyChain().valid).toBe(true);

    // 幂等：二次清扫零新回收、零新审计条目。
    const auditCountBefore = (
      collab.db.prepare("SELECT COUNT(*) AS n FROM hash_audit_entries").get() as { n: number }
    ).n;
    const second = await runStartupLifecycleSweep({ store, collab, auditChain });
    expect(second.expiredProposals).toHaveLength(0);
    const auditCountAfter = (
      collab.db.prepare("SELECT COUNT(*) AS n FROM hash_audit_entries").get() as { n: number }
    ).n;
    expect(auditCountAfter).toBe(auditCountBefore);
  });

  it("无回收时零审计噪声", async () => {
    const vault = makeVault();
    const store = new SqliteFtsReadModelStore(vault);
    openStores.push(store);
    const collab = CollabSqliteEngine.open(vault);
    openCollabs.push(collab);
    const auditChain = new AuditChainManager(vault, collab);

    const sweep = await runStartupLifecycleSweep({ store, collab, auditChain });
    expect(sweep.expiredProposals).toHaveLength(0);
    expect(sweep.purgedWikiDrafts).toBe(0);
    const auditRow = collab.db
      .prepare("SELECT seq FROM hash_audit_entries WHERE action_id = 'lifecycle.sweep'")
      .get();
    expect(auditRow).toBeUndefined();
    expect(auditChain.verifyChain().valid).toBe(true);
  });
});
