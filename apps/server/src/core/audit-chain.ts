import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AuditChainVerifyResponse, RiskTier } from "@cheeses/shared";
import type Database from "better-sqlite3";
import writeFileAtomic from "write-file-atomic";
import { getVaultRuntimePaths } from "../boot/sandbox.js";
import { sanitizeAuditDetail } from "./audit-sanitizer.js";
import { withCorrelationSummary } from "./correlation-context.js";

const AUDIT_GENESIS_HASH = "0".repeat(64);

export interface AuditChainAppendInput {
  readonly actorUserId: string;
  readonly actorRole: string;
  readonly actionId: string;
  readonly riskTier: RiskTier;
  readonly targetRef: string;
  readonly outcome: string;
  readonly detailSummary: string;
  readonly createdAt?: string;
}

export interface WriteIntentRecord {
  readonly intent_id: string;
  readonly action_id: string;
  readonly target_ref: string;
  readonly target_rel_path?: string;
  readonly pre_file_sha256: string;
  readonly actor_user_id: string;
  readonly actor_role: string;
  readonly started_at: string;
}

interface AuditAnchorRecord {
  readonly seq: number;
  readonly entry_hash: string;
  readonly updated_at: string;
}

interface AuditEntryRow {
  seq: number;
  prev_hash: string;
  entry_hash: string;
  actor_user_id: string;
  actor_role: string;
  action_id: string;
  risk_tier: string;
  target_ref: string;
  outcome: string;
  detail_summary: string;
  created_at: string;
}

function computeAuditEntryHash(
  prevHash: string,
  payload: {
    actorUserId: string;
    actorRole: string;
    actionId: string;
    riskTier: string;
    targetRef: string;
    outcome: string;
    detailSummary: string;
    createdAt: string;
  },
): string {
  const canonical = JSON.stringify([
    prevHash,
    payload.actorUserId,
    payload.actorRole,
    payload.actionId,
    payload.riskTier,
    payload.targetRef,
    payload.outcome,
    payload.detailSummary,
    payload.createdAt,
  ]);
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

/**
 * SHA-256 防篡改哈希审计链与跨库意图协议管理器（D7 / R4 / ADR-088 / ADR-091）：
 * - `hash_audit_entries` 配 SQLite `BEFORE UPDATE/DELETE` 触发器；
 * - 外部链头锚点 `.cheeses/audit-chain-head.json`（`0600`）；
 * - 崩溃意图文件 `.cheeses/write-intent.json` 启动缺口检测与 `recovery_gap` 记账。
 */
export class AuditChainManager {
  private readonly libraryRealDir: string;
  private readonly getDb: () => Database.Database;
  private readonly writeIntentPath: string;
  private readonly anchorPath: string;

  constructor(
    libraryRealDir: string,
    dbOrProvider: Database.Database | { readonly db: Database.Database },
  ) {
    this.libraryRealDir = libraryRealDir;
    this.getDb = "db" in dbOrProvider ? () => dbOrProvider.db : () => dbOrProvider;
    const paths = getVaultRuntimePaths(libraryRealDir);
    this.writeIntentPath = paths.writeIntentPath;
    this.anchorPath = paths.auditChainHeadPath;
  }

  private get db(): Database.Database {
    return this.getDb();
  }

  writeIntent(intent: WriteIntentRecord): void {
    fs.mkdirSync(path.dirname(this.writeIntentPath), { recursive: true });
    writeFileAtomic.sync(this.writeIntentPath, JSON.stringify(intent), { mode: 0o600 });
  }

  clearIntent(): void {
    fs.rmSync(this.writeIntentPath, { force: true });
  }

  appendEntryInCurrentTx(input: AuditChainAppendInput): { seq: number; entryHash: string } {
    const latest = this.db
      .prepare("SELECT seq, entry_hash FROM hash_audit_entries ORDER BY seq DESC LIMIT 1")
      .get() as { seq: number; entry_hash: string } | undefined;
    const prevHash = latest?.entry_hash ?? AUDIT_GENESIS_HASH;
    const createdAt = input.createdAt ?? new Date().toISOString();
    // v2.1 M19（契约 07 §2.5）：上下文存在时按 `corr=<id>` 前缀写入既有 detail_summary
    //（hash_audit_entries 零 DDL；前缀参与 entry_hash 计算与链校验，追加/校验同源一致）。
    const detailSummary = sanitizeAuditDetail(withCorrelationSummary(input.detailSummary));
    const entryHash = computeAuditEntryHash(prevHash, {
      actorUserId: input.actorUserId,
      actorRole: input.actorRole,
      actionId: input.actionId,
      riskTier: input.riskTier,
      targetRef: input.targetRef,
      outcome: input.outcome,
      detailSummary,
      createdAt,
    });
    const result = this.db
      .prepare(
        `INSERT INTO hash_audit_entries (
           prev_hash, entry_hash, actor_user_id, actor_role, action_id,
           risk_tier, target_ref, outcome, detail_summary, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        prevHash,
        entryHash,
        input.actorUserId,
        input.actorRole,
        input.actionId,
        input.riskTier,
        input.targetRef,
        input.outcome,
        detailSummary,
        createdAt,
      );
    return { seq: Number(result.lastInsertRowid), entryHash };
  }

  appendAndFlush(input: AuditChainAppendInput): { seq: number; entryHash: string } {
    const appendTx = this.db.transaction(() => this.appendEntryInCurrentTx(input));
    const head = appendTx();
    this.flushExternalAnchor(head.seq, head.entryHash);
    return head;
  }

  flushExternalAnchor(seq: number, entryHash: string): void {
    fs.mkdirSync(path.dirname(this.anchorPath), { recursive: true });
    const record: AuditAnchorRecord = {
      seq,
      entry_hash: entryHash,
      updated_at: new Date().toISOString(),
    };
    writeFileAtomic.sync(this.anchorPath, JSON.stringify(record), { mode: 0o600 });
  }

  readExternalAnchor(): AuditAnchorRecord | null {
    if (!fs.existsSync(this.anchorPath)) {
      return null;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.anchorPath, "utf8")) as AuditAnchorRecord;
      if (typeof parsed.seq === "number" && typeof parsed.entry_hash === "string") {
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * 启动对账防误报（契约 06 §6.1）：
   * ① 若残留 `.cheeses/write-intent.json`，检查 `hash_audit_entries` 是否已含该
   *    `intent_id`（事务已提交仅意图未删）或目标真身文件哈希仍等于 `pre_file_sha256`
   *    （写盘前崩溃真身未动）——满足任一仅静默清理意图，绝不误报 `recovery_gap`；
   *    仅当链内无该 `intent_id` 且真身哈希已变时，追加 `recovery_gap` 警示并清意图；
   * ② 若外部锚点落后 ≤ 1 条自动补刷，其余按断链交由 `verifyChain` 上报。
   */
  reconcileOnBoot(onRecoveryGap?: (intent: WriteIntentRecord) => void): boolean {
    let hadGap = false;
    if (fs.existsSync(this.writeIntentPath)) {
      let intent: WriteIntentRecord = {
        intent_id: "",
        action_id: "unknown",
        target_ref: "",
        pre_file_sha256: "",
        actor_user_id: "system",
        actor_role: "system",
        started_at: new Date().toISOString(),
      };
      try {
        intent = JSON.parse(fs.readFileSync(this.writeIntentPath, "utf8")) as WriteIntentRecord;
      } catch {
        // 损坏的意图文件按未知恢复缺口处理
      }

      const alreadyCommitted =
        Boolean(intent.intent_id) &&
        Boolean(
          this.db
            .prepare("SELECT 1 FROM hash_audit_entries WHERE detail_summary LIKE ? LIMIT 1")
            .get(`%[intent:${intent.intent_id}]%`),
        );
      const targetUnchanged = this.isTargetTruthUnchanged(intent);

      if (!alreadyCommitted && !targetUnchanged) {
        hadGap = true;
        onRecoveryGap?.(intent);
        this.appendAndFlush({
          actorUserId: "system",
          actorRole: "system",
          actionId: intent.action_id,
          riskTier: "L3",
          targetRef: intent.target_ref,
          outcome: "recovery_gap",
          detailSummary: `启动检测到未完成写入意图（原发起者：${intent.actor_user_id}）`,
        });
      }
      this.clearIntent();
    }

    const head = this.db
      .prepare("SELECT seq, entry_hash FROM hash_audit_entries ORDER BY seq DESC LIMIT 1")
      .get() as { seq: number; entry_hash: string } | undefined;
    const anchor = this.readExternalAnchor();
    if (head && (!anchor || (head.seq > anchor.seq && head.seq - anchor.seq <= 1))) {
      this.flushExternalAnchor(head.seq, head.entry_hash);
    }
    return hadGap;
  }

  private isTargetTruthUnchanged(intent: WriteIntentRecord): boolean {
    if (!intent.target_rel_path || !intent.pre_file_sha256) {
      return false;
    }
    const targetPath = path.join(this.libraryRealDir, intent.target_rel_path);
    if (!fs.existsSync(targetPath)) {
      return false;
    }
    const currentHash = crypto
      .createHash("sha256")
      .update(fs.readFileSync(targetPath))
      .digest("hex");
    return currentHash === intent.pre_file_sha256;
  }

  verifyChain(): AuditChainVerifyResponse {
    const rows = this.db
      .prepare("SELECT * FROM hash_audit_entries ORDER BY seq ASC")
      .all() as AuditEntryRow[];
    const anchor = this.readExternalAnchor();

    let expectedPrev = AUDIT_GENESIS_HASH;
    let expectedSeq = 1;
    for (const row of rows) {
      if (row.seq !== expectedSeq) {
        return {
          valid: false,
          total_entries: rows.length,
          head_seq: rows[rows.length - 1]?.seq ?? 0,
          head_hash: rows[rows.length - 1]?.entry_hash ?? AUDIT_GENESIS_HASH,
          anchor_seq: anchor?.seq ?? null,
          anchor_hash: anchor?.entry_hash ?? null,
          broken_seq: row.seq,
          reason: `审计序列号不连续（期望 ${expectedSeq}，实际 ${row.seq}）`,
        };
      }
      if (row.prev_hash !== expectedPrev) {
        return {
          valid: false,
          total_entries: rows.length,
          head_seq: rows[rows.length - 1]?.seq ?? 0,
          head_hash: rows[rows.length - 1]?.entry_hash ?? AUDIT_GENESIS_HASH,
          anchor_seq: anchor?.seq ?? null,
          anchor_hash: anchor?.entry_hash ?? null,
          broken_seq: row.seq,
          reason: "前驱哈希指针不匹配",
        };
      }
      const recomputed = computeAuditEntryHash(row.prev_hash, {
        actorUserId: row.actor_user_id,
        actorRole: row.actor_role,
        actionId: row.action_id,
        riskTier: row.risk_tier,
        targetRef: row.target_ref,
        outcome: row.outcome,
        detailSummary: row.detail_summary,
        createdAt: row.created_at,
      });
      if (recomputed !== row.entry_hash) {
        return {
          valid: false,
          total_entries: rows.length,
          head_seq: rows[rows.length - 1]?.seq ?? 0,
          head_hash: rows[rows.length - 1]?.entry_hash ?? AUDIT_GENESIS_HASH,
          anchor_seq: anchor?.seq ?? null,
          anchor_hash: anchor?.entry_hash ?? null,
          broken_seq: row.seq,
          reason: "审计记录哈希重算不一致",
        };
      }
      expectedPrev = row.entry_hash;
      expectedSeq += 1;
    }

    const headSeq = rows[rows.length - 1]?.seq ?? 0;
    const headHash = rows[rows.length - 1]?.entry_hash ?? AUDIT_GENESIS_HASH;
    if (rows.length > 0 && (!anchor || anchor.seq !== headSeq || anchor.entry_hash !== headHash)) {
      return {
        valid: false,
        total_entries: rows.length,
        head_seq: headSeq,
        head_hash: headHash,
        anchor_seq: anchor?.seq ?? null,
        anchor_hash: anchor?.entry_hash ?? null,
        broken_seq: headSeq,
        reason: "外部链头锚点与库内链头不一致（疑似截断或外部篡改）",
      };
    }

    return {
      valid: true,
      total_entries: rows.length,
      head_seq: headSeq,
      head_hash: headHash,
      anchor_seq: anchor?.seq ?? null,
      anchor_hash: anchor?.entry_hash ?? null,
      broken_seq: null,
    };
  }

  listEntries(limit: number): AuditEntryRow[] {
    return this.db
      .prepare(
        `SELECT seq, actor_user_id, actor_role, action_id, risk_tier,
                target_ref, outcome, detail_summary, created_at
         FROM hash_audit_entries
         ORDER BY seq DESC
         LIMIT ?`,
      )
      .all(limit) as AuditEntryRow[];
  }
}
