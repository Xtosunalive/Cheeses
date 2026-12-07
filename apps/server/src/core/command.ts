import fs from "node:fs";
import path from "node:path";
import type * as Shared from "@cheeses/shared";
import { type AuthContext, CheesesError, type RiskTier, assertWriteRole } from "@cheeses/shared";
import writeFileAtomic from "write-file-atomic";
import { assertPathInSandbox } from "../boot/sandbox.js";
import type { AuditChainManager } from "./audit-chain.js";
import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";
import {
  type AuditedWriteMeta,
  conceptRevisionFromWriteResponse,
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
  upsertSourceDocumentImpl,
} from "./command-sources.js";
import { applyWikiDraftImpl } from "./command-wiki.js";
import { createDefaultOntologyFile, loadOntologyFile, sha256Hex } from "./loader-truth.js";
import { serializeYamlFile } from "./loader-yaml.js";
import { upgradeOntologyForWrite } from "./policy-migration.js";
import type { ReadModelStore } from "./read-model.js";

export interface ExclusiveCommandContext {
  cleanDanglingRelations(danglingIds: readonly string[]): Promise<Shared.AutoCleanedRelation[]>;
  syncSourcesBatch(options: {
    readonly upserts: readonly SourceDocumentBatchUpsert[];
    readonly removeIds: readonly string[];
  }): Promise<{ readonly removedPaths: string[] }>;
}

export interface CommandKernel {
  readonly libraryRealDir: string;
  readonly store: ReadModelStore;
  enqueue<T>(task: () => Promise<T>): Promise<T>;
  atomicWriteRel(relPath: string, content: string): Promise<string>;
  getCurrentConcepts(): Map<string, Shared.Concept>;
  bumpAndPersistOntologyVersionUnlocked(nextVersion: number): Promise<void>;
}

/**
 * The ONLY authoritative write channel to the local truth files (Iron Rule 1).
 */
export class CommandService implements CommandKernel {
  readonly libraryRealDir: string;
  readonly store: ReadModelStore;
  readonly collab?: CollabSqliteEngine;
  readonly auditChain?: AuditChainManager;
  private writeQueue: Promise<unknown> = Promise.resolve();
  private lastWriteAtMs = 0;

  constructor(
    libraryRealDir: string,
    store: ReadModelStore,
    collab?: CollabSqliteEngine,
    auditChain?: AuditChainManager,
  ) {
    this.libraryRealDir = libraryRealDir;
    this.store = store;
    this.collab = collab;
    this.auditChain = auditChain;
  }

  getLastWriteAtMs(): number {
    return this.lastWriteAtMs;
  }

  enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(task, task);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private audited<T>(
    actionId: string,
    riskTier: RiskTier,
    targetRef: string,
    auth: AuthContext | undefined,
    task: () => Promise<T>,
    extractConceptRevision?: AuditedWriteMeta<T>["extractConceptRevision"],
  ): Promise<T> {
    if (auth) {
      assertWriteRole(auth);
    }
    return this.enqueue(() =>
      runAuditedCommandWrite(
        { collab: this.collab, auditChain: this.auditChain, libraryRealDir: this.libraryRealDir },
        { actionId, riskTier, targetRef, auth, extractConceptRevision },
        task,
      ),
    );
  }

  async persistOntologyUnlocked(next: Shared.OntologyFile): Promise<Shared.OntologyFile> {
    const upgraded = upgradeOntologyForWrite(next);
    await this.atomicWriteRel("ontology/ontology.yaml", serializeYamlFile(upgraded));
    this.store.setOntology(upgraded);
    return upgraded;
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
    if (auth) {
      assertWriteRole(auth);
    }
    return this.enqueue(() => {
      const exec = () =>
        task({
          cleanDanglingRelations: (danglingIds) => cleanDanglingRelationsImpl(this, danglingIds),
          syncSourcesBatch: (options) => syncSourcesBatchImpl(this, options),
        });
      return auditMeta
        ? runAuditedCommandWrite(
            {
              collab: this.collab,
              auditChain: this.auditChain,
              libraryRealDir: this.libraryRealDir,
            },
            { ...auditMeta, auth },
            exec,
          )
        : exec();
    });
  }

  async atomicWriteRel(relPath: string, content: string): Promise<string> {
    const absPath = assertPathInSandbox(this.libraryRealDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    await writeFileAtomic(absPath, content, { encoding: "utf8" });
    this.lastWriteAtMs = Date.now();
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
    const loaded = loadOntologyFile(this.libraryRealDir);
    const ontologyFile: Shared.OntologyFile = loaded.exists
      ? loaded.file
      : createDefaultOntologyFile();
    const updated: Shared.OntologyFile = { ...ontologyFile, ontology_version: nextVersion };
    await this.persistOntologyUnlocked(updated);
    this.store.setOntologyVersion(nextVersion);
  }

  async rebuildIndex(): Promise<Shared.RebuildIndexResponse> {
    return this.enqueue(async () => {
      const result = await this.store.rebuildFromDisk({
        cleanDanglingRelations: (danglingIds) => cleanDanglingRelationsImpl(this, danglingIds),
      });
      if (result.load_error) {
        throw new CheesesError(422, "VALIDATION_ERROR", result.load_error);
      }
      return {
        concepts_count: result.concepts_count,
        relations_count: result.relations_count,
        documents_count: result.documents_count,
        auto_removed_concepts: result.auto_removed_concepts,
        auto_cleaned_relations: result.auto_cleaned_relations,
        ontology_version: result.ontology_version,
      };
    });
  }

  createConcept(
    input: Shared.CreateConceptRequest,
    auth?: AuthContext,
  ): Promise<Shared.ConceptWriteResponse> {
    return this.audited(
      "concept.create",
      "L1",
      input.name,
      auth,
      () => createConceptImpl(this, input),
      conceptRevisionFromWriteResponse,
    );
  }

  confirmConcept(
    input: Shared.ConfirmConceptRequest,
    auth?: AuthContext,
  ): Promise<Shared.ConceptWriteResponse> {
    return this.audited(
      "concept.confirm",
      "L1",
      input.pending_key ?? input.name,
      auth,
      () => confirmConceptImpl(this, input),
      conceptRevisionFromWriteResponse,
    );
  }

  updateConcept(
    id: string,
    input: Shared.UpdateConceptRequest,
    auth?: AuthContext,
  ): Promise<Shared.ConceptWriteResponse> {
    return this.audited(
      "concept.update",
      "L3",
      id,
      auth,
      () => updateConceptImpl(this, id, input),
      conceptRevisionFromWriteResponse,
    );
  }

  rejectPendingConcept(
    pendingKey: string,
    auth?: AuthContext,
  ): Promise<{ rejected: true; entries: Shared.DecisionEntry[] }> {
    return this.audited("concept.reject", "L1", pendingKey, auth, () =>
      rejectPendingConceptImpl(this, pendingKey),
    );
  }

  stashPendingConcept(
    input: Shared.StashPendingConceptRequest,
    auth?: AuthContext,
  ): Promise<Shared.StashPendingConceptResponse> {
    return this.audited("concept.stash_pending", "L1", input.name, auth, () =>
      stashPendingConceptImpl(this, input),
    );
  }

  batchConfirmPendingConcepts(
    input: Shared.BatchPendingKeysRequest,
    auth?: AuthContext,
  ): Promise<Shared.BatchConfirmConceptsResponse> {
    return this.audited(
      "concept.batch_confirm",
      "L1",
      `${input.pending_keys.length} items`,
      auth,
      () => batchConfirmPendingConceptsImpl(this, input),
    );
  }

  batchRejectPendingConcepts(
    input: Shared.BatchPendingKeysRequest,
    auth?: AuthContext,
  ): Promise<Shared.BatchRejectConceptsResponse> {
    return this.audited(
      "concept.batch_reject",
      "L1",
      `${input.pending_keys.length} items`,
      auth,
      () => batchRejectPendingConceptsImpl(this, input),
    );
  }

  createRelation(
    input: Shared.CreateRelationRequest,
    auth?: AuthContext,
  ): Promise<Shared.CreateRelationResponse> {
    return this.audited(
      "relation.create",
      "L3",
      `${input.source_id}->${input.target_id}`,
      auth,
      () => createRelationImpl(this, input),
    );
  }

  deleteRelation(id: string, auth?: AuthContext): Promise<Shared.DeleteRelationResponse> {
    return this.audited("relation.delete", "L3", id, auth, () => deleteRelationImpl(this, id));
  }

  acceptCluster(
    clusterId: string,
    input: Shared.ClusterAcceptRequest,
    auth?: AuthContext,
  ): Promise<Shared.ClusterAcceptResponse> {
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
  ): Promise<Shared.PendingRelationConfirmResponse> {
    return this.audited("relation.confirm_pending", "L2", pendingRelId, auth, () =>
      confirmPendingRelationImpl(this, pendingRelId, input),
    );
  }

  rejectPendingRelation(pendingRelId: string, auth?: AuthContext): Promise<{ rejected: true }> {
    return this.audited("relation.reject_pending", "L2", pendingRelId, auth, () =>
      rejectPendingRelationImpl(this, pendingRelId),
    );
  }

  applyWikiDraft(
    conceptId: string,
    input: Shared.WikiApplyRequest,
    auth?: AuthContext,
  ): Promise<Shared.ConceptWriteResponse> {
    return this.audited(
      "concept.wiki_apply",
      "L3",
      conceptId,
      auth,
      () => applyWikiDraftImpl(this, conceptId, input),
      conceptRevisionFromWriteResponse,
    );
  }

  cleanDanglingRelations(danglingIds: readonly string[]): Promise<Shared.AutoCleanedRelation[]> {
    return this.enqueue(() => cleanDanglingRelationsImpl(this, danglingIds));
  }

  upsertSourceDocument(
    entry: Shared.SourceDocumentEntry,
    runtimeInfo: {
      readonly content_hash: string;
      readonly status: Shared.DocumentSyncStatus;
      readonly content_markdown?: string;
      readonly wikilinks?: Shared.WikilinkOccurrence[];
    },
  ): Promise<Shared.SourceDocument> {
    return this.enqueue(() => upsertSourceDocumentImpl(this, entry, runtimeInfo));
  }

  acknowledgeSourceDocument(
    id: string,
    currentDiskHash: string,
    auth?: AuthContext,
  ): Promise<Shared.SourceDocument> {
    return this.audited("document.acknowledge", "L1", id, auth, () =>
      acknowledgeSourceDocumentImpl(this, id, currentDiskHash),
    );
  }

  removeMissingSourceDocuments(missingIds: readonly string[]): Promise<string[]> {
    return this.enqueue(() => removeMissingSourceDocumentsImpl(this, missingIds));
  }

  async ensureDefaultOntologyFile(): Promise<Shared.OntologyFile> {
    return this.enqueue(async () => {
      const loaded = loadOntologyFile(this.libraryRealDir);
      if (loaded.exists) {
        return loaded.file;
      }
      return this.persistOntologyUnlocked(createDefaultOntologyFile());
    });
  }
}

export type { SourceDocumentBatchUpsert } from "./command-sources.js";
