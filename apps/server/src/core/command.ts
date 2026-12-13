import fs from "node:fs";
import path from "node:path";
import type * as Shared from "@cheeses/shared";
import {
  type AuthContext,
  CheesesError,
  type RiskTier,
  assertWriteRole,
  getActorUserId,
} from "@cheeses/shared";
import writeFileAtomic from "write-file-atomic";
import { assertPathInSandbox } from "../boot/sandbox.js";
import { classifyConceptUpdateRisk } from "./action-factory.js";
import type { AuditChainManager } from "./audit-chain.js";
import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";
import {
  acceptDedupeMergeImpl,
  conceptRevisionFromDedupeResult,
  createSuggestedRelationImpl,
  recordAssistDecisionImpl,
} from "./command-assist.js";
import {
  type AuditedWriteMeta,
  batchConfirmActivityEvents,
  bumpAndPersistOntologyVersion,
  conceptRevisionFromWriteResponse,
  persistOntologyFileUnlocked,
  rebuildIndexCommand,
  recordExternalConceptSyncTx,
  runAuditedCommandWrite,
} from "./command-audit.js";
import {
  batchConfirmPendingConceptsImpl,
  batchRejectPendingConceptsImpl,
} from "./command-batch-pending.js";
import {
  confirmConceptImpl,
  createConceptImpl,
  rejectPendingConceptImpl,
  updateConceptImpl,
} from "./command-concepts.js";
import { stashPendingConceptImpl } from "./command-pending.js";
import {
  acceptClusterImpl,
  confirmPendingRelationImpl,
  rejectPendingRelationImpl,
} from "./command-proposals.js";
import {
  cleanDanglingRelationsImpl,
  createRelationImpl,
  deleteRelationImpl,
} from "./command-relations.js";
import {
  type SourceDocumentBatchUpsert,
  acknowledgeSourceDocumentImpl,
  removeMissingSourceDocumentsImpl,
  syncSourcesBatchImpl,
  updateSourceDocumentAuthorImpl,
  upsertSourceDocumentImpl,
} from "./command-sources.js";
import { applyWikiDraftImpl } from "./command-wiki.js";
import { createDefaultOntologyFile, loadOntologyFile, sha256Hex } from "./loader-truth.js";
import type { ReadModelStore } from "./read-model.js";

export interface ExclusiveCommandContext {
  cleanDanglingRelations(danglingIds: readonly string[]): Promise<Shared.AutoCleanedRelation[]>;
  syncSourcesBatch(options: {
    readonly upserts: readonly SourceDocumentBatchUpsert[];
    readonly removeIds: readonly string[];
  }): Promise<{ readonly removedPaths: string[] }>;
  recordExternalConceptSync(removedCount: number): void;
}

export interface CommandKernel {
  readonly libraryRealDir: string;
  readonly store: ReadModelStore;
  readonly collab?: CollabSqliteEngine;
  readonly auditChain?: AuditChainManager;
  enqueue<T>(task: () => Promise<T>): Promise<T>;
  atomicWriteRel(relPath: string, content: string): Promise<string>;
  getCurrentConcepts(): Map<string, Shared.Concept>;
  bumpAndPersistOntologyVersionUnlocked(nextVersion: number): Promise<void>;
}

/**
 * The ONLY authoritative write channel to the local truth files (Iron Rule 1).
 */
export class CommandService implements CommandKernel {
  private writeQueue: Promise<unknown> = Promise.resolve();
  private lastWriteAtMs = 0;
  private readonly lastWriteAtByPath = new Map<string, number>();

  constructor(
    readonly libraryRealDir: string,
    readonly store: ReadModelStore,
    readonly collab?: CollabSqliteEngine,
    readonly auditChain?: AuditChainManager,
  ) {}

  getLastWriteAtMs(): number {
    return this.lastWriteAtMs;
  }

  getPathWriteAtMs(relPath: string): number {
    return this.lastWriteAtByPath.get(relPath.replace(/\\/g, "/").replace(/^\/+/, "")) ?? 0;
  }

  enqueue<T>(task: () => Promise<T>): Promise<T> {
    const noop = () => undefined;
    const next = this.writeQueue.then(task, task);
    this.writeQueue = next.then(noop, noop);
    return next;
  }
  private auditDeps() {
    return {
      collab: this.collab,
      auditChain: this.auditChain,
      libraryRealDir: this.libraryRealDir,
    };
  }

  private audited<T>(
    actionId: string,
    riskTier: RiskTier,
    targetRef: string,
    auth: AuthContext | undefined,
    task: (actorUserId?: string) => Promise<T>,
    extractConceptRevision?: AuditedWriteMeta<T>["extractConceptRevision"],
    extractActivityEvents?: AuditedWriteMeta<T>["extractActivityEvents"],
  ): Promise<T> {
    if (auth) assertWriteRole(auth);
    const actorUserId = auth ? getActorUserId(auth) : undefined;
    return this.enqueue(() =>
      runAuditedCommandWrite(
        this.auditDeps(),
        { actionId, riskTier, targetRef, auth, extractConceptRevision, extractActivityEvents },
        () => task(actorUserId),
      ),
    );
  }

  async persistOntologyUnlocked(next: Shared.OntologyFile): Promise<Shared.OntologyFile> {
    return persistOntologyFileUnlocked(this, next);
  }

  async runExclusive<T>(
    task: (ctx: ExclusiveCommandContext) => Promise<T>,
    auth?: AuthContext,
    auditMeta?: {
      readonly actionId: string;
      readonly riskTier: RiskTier;
      readonly targetRef?: string;
    },
  ): Promise<T> {
    if (auth) assertWriteRole(auth);
    return this.enqueue(() => {
      const exec = () =>
        task({
          cleanDanglingRelations: (danglingIds) => cleanDanglingRelationsImpl(this, danglingIds),
          syncSourcesBatch: (options) => syncSourcesBatchImpl(this, options),
          recordExternalConceptSync: (removedCount) =>
            recordExternalConceptSyncTx(this.auditDeps(), removedCount),
        });
      return auditMeta
        ? runAuditedCommandWrite(this.auditDeps(), { ...auditMeta, auth }, exec)
        : exec();
    });
  }

  async atomicWriteRel(relPath: string, content: string): Promise<string> {
    const absPath = assertPathInSandbox(this.libraryRealDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    await writeFileAtomic(absPath, content, { encoding: "utf8" });
    const now = Date.now();
    this.lastWriteAtMs = now;
    this.lastWriteAtByPath.set(relPath.replace(/\\/g, "/").replace(/^\/+/, ""), now);
    return sha256Hex(content);
  }

  getCurrentConcepts(): Map<string, Shared.Concept> {
    const map = new Map<string, Shared.Concept>();
    for (const [id, rec] of this.store.conceptsById) {
      map.set(id, rec.concept);
    }
    return map;
  }

  async bumpAndPersistOntologyVersionUnlocked(nextVersion: number): Promise<void> {
    await bumpAndPersistOntologyVersion(this, nextVersion);
  }

  async rebuildIndex(): Promise<Shared.RebuildIndexResponse> {
    return this.enqueue(() =>
      rebuildIndexCommand(this.store, (danglingIds) =>
        cleanDanglingRelationsImpl(this, danglingIds),
      ),
    );
  }

  createConcept(input: Shared.CreateConceptRequest, auth?: AuthContext) {
    return this.audited(
      "concept.create",
      "L1",
      input.name,
      auth,
      (uid) => createConceptImpl(this, input, uid),
      conceptRevisionFromWriteResponse,
    );
  }

  confirmConcept(input: Shared.ConfirmConceptRequest, auth?: AuthContext) {
    return this.audited(
      "concept.confirm",
      "L1",
      input.pending_key ?? input.name,
      auth,
      (uid) => confirmConceptImpl(this, input, uid),
      conceptRevisionFromWriteResponse,
    );
  }

  updateConcept(id: string, input: Shared.UpdateConceptRequest, auth?: AuthContext) {
    const existing = this.store.getConceptById(id)?.concept;
    const riskTier: RiskTier = existing ? classifyConceptUpdateRisk(existing, input) : "L3";
    return this.audited(
      "concept.update",
      riskTier,
      id,
      auth,
      (uid) => updateConceptImpl(this, id, input, uid),
      conceptRevisionFromWriteResponse,
    );
  }

  rejectPendingConcept(pendingKey: string, auth?: AuthContext) {
    return this.audited("concept.reject", "L1", pendingKey, auth, () =>
      rejectPendingConceptImpl(this, pendingKey),
    );
  }

  stashPendingConcept(input: Shared.StashPendingConceptRequest, auth?: AuthContext) {
    return this.audited("concept.stash_pending", "L1", input.name, auth, (uid) =>
      stashPendingConceptImpl(this, input, uid),
    );
  }

  batchConfirmPendingConcepts(input: Shared.BatchPendingKeysRequest, auth?: AuthContext) {
    return this.audited(
      "concept.batch_confirm",
      "L1",
      `${input.pending_keys.length} items`,
      auth,
      (uid) => batchConfirmPendingConceptsImpl(this, input, uid, auth),
      undefined,
      batchConfirmActivityEvents,
    );
  }

  batchRejectPendingConcepts(input: Shared.BatchPendingKeysRequest, auth?: AuthContext) {
    return this.audited(
      "concept.batch_reject",
      "L1",
      `${input.pending_keys.length} items`,
      auth,
      () => batchRejectPendingConceptsImpl(this, input),
    );
  }

  createRelation(input: Shared.CreateRelationRequest, auth?: AuthContext) {
    return this.audited(
      "relation.create",
      "L3",
      `${input.source_id}->${input.target_id}`,
      auth,
      () => createRelationImpl(this, input),
    );
  }

  deleteRelation(id: string, auth?: AuthContext) {
    return this.audited("relation.delete", "L3", id, auth, () => deleteRelationImpl(this, id));
  }

  acceptCluster(clusterId: string, input: Shared.ClusterAcceptRequest, auth?: AuthContext) {
    return this.audited(
      "cluster.accept",
      "L2",
      clusterId,
      auth,
      () => acceptClusterImpl(this, clusterId, input),
      (res) =>
        res.concept && res.file_sha256
          ? { conceptId: res.concept.id, fileSha256: res.file_sha256, snapshot: res.concept }
          : null,
    );
  }

  confirmPendingRelation(
    pendingRelId: string,
    input: Shared.PendingRelationConfirmRequest,
    auth?: AuthContext,
  ) {
    return this.audited("relation.confirm_pending", "L2", pendingRelId, auth, () =>
      confirmPendingRelationImpl(this, pendingRelId, input, auth),
    );
  }

  rejectPendingRelation(pendingRelId: string, auth?: AuthContext) {
    return this.audited("relation.reject_pending", "L2", pendingRelId, auth, () =>
      rejectPendingRelationImpl(this, pendingRelId),
    );
  }

  applyWikiDraft(conceptId: string, input: Shared.WikiApplyRequest, auth?: AuthContext) {
    return this.audited(
      "concept.wiki_apply",
      "L3",
      conceptId,
      auth,
      (uid) => applyWikiDraftImpl(this, conceptId, input, uid, auth),
      conceptRevisionFromWriteResponse,
    );
  }

  cleanDanglingRelations(danglingIds: readonly string[]): Promise<Shared.AutoCleanedRelation[]> {
    return this.enqueue(() => cleanDanglingRelationsImpl(this, danglingIds));
  }

  upsertSourceDocument(
    entry: Shared.SourceDocumentEntry,
    runtimeInfo: SourceDocumentBatchUpsert["runtimeInfo"],
  ): Promise<Shared.SourceDocument> {
    return this.enqueue(() => upsertSourceDocumentImpl(this, entry, runtimeInfo));
  }

  acknowledgeSourceDocument(id: string, currentDiskHash: string, auth?: AuthContext) {
    return this.audited("document.acknowledge", "L1", id, auth, () =>
      acknowledgeSourceDocumentImpl(this, id, currentDiskHash),
    );
  }

  updateSourceDocumentAuthor(id: string, authorUserId: string | null, auth?: AuthContext) {
    return this.audited("document.update_author", "L1", id, auth, () =>
      updateSourceDocumentAuthorImpl(this, id, authorUserId),
    );
  }

  removeMissingSourceDocuments(missingIds: readonly string[]): Promise<string[]> {
    return this.enqueue(() => removeMissingSourceDocumentsImpl(this, missingIds));
  }

  acceptDedupeMerge(input: Shared.DedupeAcceptRequest, auth?: AuthContext) {
    const ref = `${input.left_ref_kind}:${input.left_ref_id}|${input.right_ref_kind}:${input.right_ref_id}`;
    return this.audited(
      "assist.dedupe_accept",
      "L2",
      ref,
      auth,
      (uid) => acceptDedupeMergeImpl(this, input, uid),
      conceptRevisionFromDedupeResult,
    );
  }

  createSuggestedRelation(input: Shared.RelationSuggestionAcceptRequest, auth?: AuthContext) {
    return this.audited(
      "assist.relation_accept",
      "L2",
      `${input.source_id}->${input.target_id}`,
      auth,
      (uid) => createSuggestedRelationImpl(this, input, uid),
    );
  }

  recordAssistDecision(entry: Shared.DecisionEntry, auth?: AuthContext) {
    const actionId = entry.kind === "dedupe" ? "assist.dedupe_reject" : "assist.relation_reject";
    return this.audited(actionId, "L1", entry.fingerprint, auth, () =>
      recordAssistDecisionImpl(this, entry),
    );
  }

  ensureDefaultOntologyFile() {
    return this.enqueue(async () => {
      const loaded = loadOntologyFile(this.libraryRealDir);
      return loaded.exists
        ? loaded.file
        : this.persistOntologyUnlocked(createDefaultOntologyFile());
    });
  }
}

export type { SourceDocumentBatchUpsert } from "./command-sources.js";
export { buildScannedSourceEntry } from "./command-sources.js";
