import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  type AuthContext,
  type ConceptWriteResponse,
  type RiskTier,
  getActorRole,
  getActorUserId,
} from "@cheeses/shared";
import type { AuditChainManager } from "./audit-chain.js";
import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";

export interface AuditedWriteMeta<T> {
  readonly actionId: string;
  readonly riskTier: RiskTier;
  readonly targetRef?: string;
  readonly targetRelPath?: string;
  readonly touchesTruthFile?: boolean;
  readonly detailSummary?: string;
  readonly auth?: AuthContext;
  readonly extractConceptRevision?: (result: T) => {
    readonly conceptId: string;
    readonly fileSha256: string;
    readonly snapshot: unknown;
  } | null;
}

export function conceptRevisionFromWriteResponse(res: ConceptWriteResponse) {
  return {
    conceptId: res.concept.id,
    fileSha256: res.file_sha256,
    snapshot: res.concept,
  };
}

function readPreFileSha256(
  libraryRealDir: string | undefined,
  relPath: string | undefined,
): string {
  if (!libraryRealDir || !relPath) return "";
  const abs = path.join(libraryRealDir, relPath);
  if (!fs.existsSync(abs)) return "";
  return crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex");
}

/**
 * 跨真身 + 双 SQLite 4 步提交协议（ADR-088 / 契约 06 §6.1）：
 * 仅对涉及真身文件写入的动作落 `.cheeses/write-intent.json`（含 `intent_id` 与写前
 * `pre_file_sha256`）；纯 `collab.sqlite` 写直接单事务入链不落意图。
 */
export async function runAuditedCommandWrite<T>(
  deps: {
    readonly collab?: CollabSqliteEngine;
    readonly auditChain?: AuditChainManager;
    readonly libraryRealDir?: string;
  },
  meta: AuditedWriteMeta<T>,
  task: () => Promise<T>,
): Promise<T> {
  const { collab, auditChain } = deps;
  if (!collab || !auditChain) {
    return task();
  }

  const actorUserId = getActorUserId(meta.auth);
  const actorRole = getActorRole(meta.auth);
  const targetRef = meta.targetRef ?? "";
  const touchesTruth = meta.touchesTruthFile !== false;
  const intentId = crypto.randomUUID();

  if (touchesTruth) {
    auditChain.writeIntent({
      intent_id: intentId,
      action_id: meta.actionId,
      target_ref: targetRef,
      ...(meta.targetRelPath ? { target_rel_path: meta.targetRelPath } : {}),
      pre_file_sha256: readPreFileSha256(deps.libraryRealDir, meta.targetRelPath),
      actor_user_id: actorUserId,
      actor_role: actorRole,
      started_at: new Date().toISOString(),
    });
  }

  let result: T;
  try {
    result = await task();
  } catch (err) {
    if (touchesTruth) {
      auditChain.clearIntent();
    }
    throw err;
  }

  const now = new Date().toISOString();
  const rev = meta.extractConceptRevision?.(result) ?? null;
  const resolvedTarget = rev?.conceptId ?? targetRef;
  const baseSummary = meta.detailSummary ?? meta.actionId;
  const detailSummary = touchesTruth ? `${baseSummary} [intent:${intentId}]` : baseSummary;

  const commitTx = collab.db.transaction(() => {
    if (rev) {
      collab.recordConceptRevision({
        conceptId: rev.conceptId,
        fileSha256: rev.fileSha256,
        snapshotJson: JSON.stringify(rev.snapshot),
        createdAt: now,
      });
    }
    collab.recordSystemChangeCursor({
      family: meta.actionId.split(".")[0] ?? "system",
      entityId: resolvedTarget,
      updatedAt: now,
    });
    return auditChain.appendEntryInCurrentTx({
      actorUserId,
      actorRole,
      actionId: meta.actionId,
      riskTier: meta.riskTier,
      targetRef: resolvedTarget,
      outcome: "ok",
      detailSummary,
      createdAt: now,
    });
  });

  const head = commitTx();
  auditChain.flushExternalAnchor(head.seq, head.entryHash);
  if (touchesTruth) {
    auditChain.clearIntent();
  }
  return result;
}
