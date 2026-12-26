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
import { assertPathInSandbox } from "../boot/sandbox.js";
import { createDefaultOntologyFile, loadOntologyFile } from "./loader-truth.js";
import { serializeYamlFile } from "./loader-yaml.js";
import { upgradeOntologyForWrite } from "./policy-migration.js";
import type { ReadModelStore } from "./read-model.js";

export async function persistOntologyFileUnlocked(
  deps: {
    readonly store: ReadModelStore;
    readonly atomicWriteRel: (relPath: string, content: string) => Promise<string>;
  },
  next: import("@cheeses/shared").OntologyFile,
): Promise<import("@cheeses/shared").OntologyFile> {
  const upgraded = upgradeOntologyForWrite(next);
  await deps.atomicWriteRel("ontology/ontology.yaml", serializeYamlFile(upgraded));
  deps.store.setOntology(upgraded);
  return upgraded;
}

export async function bumpAndPersistOntologyVersion(
  deps: {
    readonly libraryRealDir: string;
    readonly store: ReadModelStore;
    readonly persistOntologyUnlocked: (
      next: import("@cheeses/shared").OntologyFile,
    ) => Promise<import("@cheeses/shared").OntologyFile>;
  },
  nextVersion: number,
): Promise<void> {
  const loaded = loadOntologyFile(deps.libraryRealDir);
  const ontologyFile = loaded.exists ? loaded.file : createDefaultOntologyFile();
  await deps.persistOntologyUnlocked({ ...ontologyFile, ontology_version: nextVersion });
  deps.store.setOntologyVersion(nextVersion);
}

export async function rebuildIndexCommand(
  store: ReadModelStore,
  cleanDanglingRelations: (
    danglingIds: readonly string[],
  ) => Promise<import("@cheeses/shared").AutoCleanedRelation[]>,
): Promise<import("@cheeses/shared").RebuildIndexResponse> {
  const result = await store.rebuildFromDisk({ cleanDanglingRelations });
  if (result.load_error) {
    throw new (await import("@cheeses/shared")).CheesesError(
      422,
      "VALIDATION_ERROR",
      result.load_error,
    );
  }
  return {
    concepts_count: result.concepts_count,
    relations_count: result.relations_count,
    documents_count: result.documents_count,
    auto_removed_concepts: result.auto_removed_concepts,
    auto_cleaned_relations: result.auto_cleaned_relations,
    ontology_version: result.ontology_version,
  };
}
import type { AuditChainManager } from "./audit-chain.js";
import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";

export function authorFieldsForCreate(actorUserId?: string) {
  return actorUserId ? { created_by_user_id: actorUserId, updated_by_user_id: actorUserId } : {};
}

export function authorFieldsForUpdate(
  prevCreated?: string | null,
  prevUpdated?: string | null,
  actorUserId?: string,
) {
  const updated = actorUserId ?? prevUpdated ?? undefined;
  return {
    ...(prevCreated ? { created_by_user_id: prevCreated } : {}),
    ...(updated ? { updated_by_user_id: updated } : {}),
  };
}

export function generateSafeConceptNotePath(
  libraryRealDir: string,
  conceptName: string,
  conceptId: string,
): string {
  const conceptsDir = assertPathInSandbox(libraryRealDir, "concepts");
  const existingLower = new Set<string>();
  if (fs.existsSync(conceptsDir)) {
    for (const entry of fs.readdirSync(conceptsDir)) {
      existingLower.add(entry.toLowerCase());
    }
  }
  let sanitized = "";
  for (const ch of conceptName.trim()) {
    const code = ch.codePointAt(0) ?? 0;
    sanitized += code < 0x20 || '<>:"/\\|?*'.includes(ch) ? "-" : ch;
  }
  let base = sanitized
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "");
  if (!base) base = "concept";
  if (base.length > 80) base = base.slice(0, 80).replace(/-+$/, "");
  const primary = `${base}.md`;
  if (!existingLower.has(primary.toLowerCase())) return `concepts/${primary}`;
  const compactId = conceptId.replace(/-/g, "").toLowerCase();
  const shortCandidate = `${base}-${compactId.slice(0, 8) || "id"}.md`;
  if (!existingLower.has(shortCandidate.toLowerCase())) return `concepts/${shortCandidate}`;
  const extendedCandidate = `${base}-${compactId.slice(0, 12)}.md`;
  if (!existingLower.has(extendedCandidate.toLowerCase())) return `concepts/${extendedCandidate}`;
  return `concepts/${base}-${compactId}.md`;
}

export interface ActivityEventDraft {
  readonly targetKind: string;
  readonly targetId: string;
  readonly eventType: string;
  readonly summary: string;
  readonly payload?: Record<string, unknown>;
}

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
  readonly extractActivityEvents?: (result: T) => readonly ActivityEventDraft[];
}

const ACTION_ACTIVITY_SUMMARY: Record<string, string> = {
  "concept.create": "新建概念",
  "concept.confirm": "确认概念转正",
  "concept.update": "更新概念内容",
  "concept.evidence.refresh": "同步来源引用",
  "concept.evidence_refresh": "同步来源引用",
  "concept.wiki_apply": "应用综述正文",
  "cluster.accept": "合并同义概念",
};

export function batchConfirmActivityEvents(res: {
  readonly confirmed: ReadonlyArray<{ readonly pending_key: string; readonly concept_id: string }>;
}): ActivityEventDraft[] {
  return res.confirmed.map((c) => ({
    targetKind: "concept",
    targetId: c.concept_id,
    eventType: "concept.confirm",
    summary: "确认概念转正",
    payload: { pending_key: c.pending_key },
  }));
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
    const extraEvents = meta.extractActivityEvents?.(result) ?? [];
    if (extraEvents.length > 0) {
      for (const ev of extraEvents) {
        collab.recordActivityEvent({
          eventId: crypto.randomUUID(),
          targetKind: ev.targetKind,
          targetId: ev.targetId,
          actorUserId,
          eventType: ev.eventType,
          summary: ev.summary,
          payloadJson: JSON.stringify(ev.payload ?? {}),
          createdAt: now,
        });
      }
    } else if (rev) {
      collab.recordActivityEvent({
        eventId: crypto.randomUUID(),
        targetKind: "concept",
        targetId: rev.conceptId,
        actorUserId,
        eventType: meta.actionId,
        summary: ACTION_ACTIVITY_SUMMARY[meta.actionId] ?? meta.actionId,
        payloadJson: JSON.stringify({ file_sha256: rev.fileSha256 }),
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

interface ScanSyncAuditDeps {
  readonly collab?: CollabSqliteEngine;
  readonly auditChain?: AuditChainManager;
}

/** 扫描类概念变更留痕：推进系统变更游标（轮询端据此刷新）并以本机 Owner 入审计链。 */
function recordScanSyncTx(deps: ScanSyncAuditDeps, actionId: string, detailSummary: string): void {
  const { collab, auditChain } = deps;
  if (!collab || !auditChain) return;
  const now = new Date().toISOString();
  const head = collab.db.transaction(() => {
    collab.recordSystemChangeCursor({
      family: "concept",
      entityId: "scan_sync",
      updatedAt: now,
    });
    return auditChain.appendEntryInCurrentTx({
      actorUserId: "local-owner",
      actorRole: "owner",
      actionId,
      riskTier: "L1",
      targetRef: "concepts/",
      outcome: "ok",
      detailSummary,
      createdAt: now,
    });
  })();
  auditChain.flushExternalAnchor(head.seq, head.entryHash);
}

export function recordExternalConceptSyncTx(deps: ScanSyncAuditDeps, removedCount: number): void {
  recordScanSyncTx(
    deps,
    "library.scan_sync",
    removedCount > 0
      ? `扫描同步外部概念文件变更（含清理 ${removedCount} 个已删概念）`
      : "扫描同步外部概念文件增改",
  );
}

/**
 * 扫描对账回写概念页证据路径后的留痕（#76）：系统写动了真身，必须可追溯。只记审计与
 * 游标，不记修订快照（否则会把概念「更新时间」刷成扫描时刻）。
 */
export function recordConceptEvidencePathSyncTx(
  deps: ScanSyncAuditDeps,
  rewrittenCount: number,
): void {
  recordScanSyncTx(
    deps,
    "concept.evidence_path_sync",
    `扫描同步 ${rewrittenCount} 个概念页的证据路径`,
  );
}
