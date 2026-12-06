import fs from "node:fs";
import path from "node:path";
import {
  type AuthContext,
  type AutoCleanedRelation,
  type BatchConfirmConceptsResponse,
  type BatchPendingKeysRequest,
  type BatchRejectConceptsResponse,
  CheesesError,
  type ClusterAcceptRequest,
  type ClusterAcceptResponse,
  type Concept,
  type ConceptWriteResponse,
  type ConfirmConceptRequest,
  type CreateConceptRequest,
  type CreateRelationRequest,
  type CreateRelationResponse,
  type DecisionEntry,
  type DeleteRelationResponse,
  type DocumentSyncStatus,
  type OntologyFile,
  type PendingRelationConfirmRequest,
  type PendingRelationConfirmResponse,
  type RebuildIndexResponse,
  type SourceDocument,
  type SourceDocumentEntry,
  type StashPendingConceptRequest,
  type StashPendingConceptResponse,
  type UpdateConceptRequest,
  type WikiApplyRequest,
  type WikilinkOccurrence,
  assertWriteRole,
} from "@cheeses/shared";
import writeFileAtomic from "write-file-atomic";
import { assertPathInSandbox } from "../boot/sandbox.js";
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
  cleanDanglingRelations(danglingIds: readonly string[]): Promise<AutoCleanedRelation[]>;
  syncSourcesBatch(options: {
    readonly upserts: readonly SourceDocumentBatchUpsert[];
    readonly removeIds: readonly string[];
  }): Promise<{ readonly removedPaths: string[] }>;
}

/**
 * Internal kernel surface shared by the split Command modules (concepts / relations /
 * sources). The public behavior of `CommandService` (methods, gates, version rules) is
 * byte-for-byte identical to the pre-split single class.
 */
export interface CommandKernel {
  readonly libraryRealDir: string;
  readonly store: ReadModelStore;
  enqueue<T>(task: () => Promise<T>): Promise<T>;
  atomicWriteRel(relPath: string, content: string): Promise<string>;
  getCurrentConcepts(): Map<string, Concept>;
  bumpAndPersistOntologyVersionUnlocked(nextVersion: number): Promise<void>;
}

/**
 * The ONLY authoritative write channel to the local truth files (Iron Rule 1):
 * - Serial queue lock preventing interleaved writes
 * - Path sandbox enforcement (Gate 1)
 * - Unified VAL-01~05 validation (Gate 2)
 * - Pre-write disk sha256 verification throwing 409 with { ours, theirs } (Gate 3)
 * - Single-file atomic replacement via `write-file-atomic` + immediate read model refresh (Gate 4)
 * - Bumps `ontology_version` ONLY for the official ontology knowledge mutations.
 */
export class CommandService implements CommandKernel {
  readonly libraryRealDir: string;
  readonly store: ReadModelStore;
  private writeQueue: Promise<unknown> = Promise.resolve();
  /**
   * EC-11 自写抑制窗口支撑：记录最近一次 Command 落盘完成时刻（ms）。
   * 初始 0 表示尚无任何写入。M5 watcher/scan 在比对磁盘变动时据此跳过
   * 1500ms 抑制窗口内由本服务自己写入的文件，防止自动同步风暴。
   */
  private lastWriteAtMs = 0;

  constructor(libraryRealDir: string, store: ReadModelStore) {
    this.libraryRealDir = libraryRealDir;
    this.store = store;
  }

  /** 最近一次 Command 原子落盘完成的 Unix 毫秒时间戳（初始 0），供 1500ms 自写抑制窗口判断。 */
  getLastWriteAtMs(): number {
    return this.lastWriteAtMs;
  }

  enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(task, task);
    // Keep queue chain healthy even when a task throws
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * `ontology/ontology.yaml` 唯一正式落盘原语（v1.3 ADR-073 旧库保守迁移写侧收口）：
   * 任何经 Command 对 ontology.yaml 的正式写盘必须经此原语——在同一原子写内升级为
   * v1.3 新格式（补写生效态 `access_policy` + 剔除全部 `domains[].ai_accessible` 废弃
   * 字段），随后刷新内存生效态。版本 bump 语义由调用方自行决定。
   */
  async persistOntologyUnlocked(next: OntologyFile): Promise<OntologyFile> {
    const upgraded = upgradeOntologyForWrite(next);
    await this.atomicWriteRel("ontology/ontology.yaml", serializeYamlFile(upgraded));
    this.store.setOntology(upgraded);
    return upgraded;
  }

  /**
   * Executes a multi-step compound operation (such as full library scan) exclusively inside
   * the serial write queue, providing unlocked atomic batch primitives to prevent races and
   * avoid re-entrant deadlocks.
   *
   * 1.0 LocalOwner 写门（ADR-050，契约 07 §2.1 API 门）：可选 `auth` 参数——传入且
   * `role !== "local_owner"` 时在入队前直接抛 403（`assertWriteRole`）；不传时行为与
   * 既有调用完全兼容（当前唯一临缝形态：M8 Server 步接线后由 routes/middleware 强制
   * 传入，本注释届时随临缝移除，不留常驻兼容层）。
   */
  async runExclusive<T>(
    task: (ctx: ExclusiveCommandContext) => Promise<T>,
    auth?: AuthContext,
  ): Promise<T> {
    if (auth) {
      assertWriteRole(auth);
    }
    return this.enqueue(() =>
      task({
        cleanDanglingRelations: (danglingIds) => cleanDanglingRelationsImpl(this, danglingIds),
        syncSourcesBatch: (options) => syncSourcesBatchImpl(this, options),
      }),
    );
  }

  async atomicWriteRel(relPath: string, content: string): Promise<string> {
    const absPath = assertPathInSandbox(this.libraryRealDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    await writeFileAtomic(absPath, content, { encoding: "utf8" });
    // EC-11：成功落盘即刷新自写抑制时刻（在串行队列内执行，天然无竞争）
    this.lastWriteAtMs = Date.now();
    return sha256Hex(content);
  }

  getCurrentConcepts(): Map<string, Concept> {
    const map = new Map<string, Concept>();
    for (const [id, rec] of this.store.conceptsById) {
      map.set(id, rec.concept);
    }
    return map;
  }

  async bumpAndPersistOntologyVersionUnlocked(nextVersion: number): Promise<void> {
    const loaded = loadOntologyFile(this.libraryRealDir);
    const ontologyFile: OntologyFile = loaded.exists ? loaded.file : createDefaultOntologyFile();

    const updated: OntologyFile = {
      ...ontologyFile,
      ontology_version: nextVersion,
    };
    await this.persistOntologyUnlocked(updated);
    this.store.setOntologyVersion(nextVersion);
  }

  /**
   * Rebuilds the read model from disk inside the serial queue,
   * automatically cascade-cleaning any dangling relations via the atomic Command path.
   */
  async rebuildIndex(): Promise<RebuildIndexResponse> {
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

  /**
   * Manual `+ 新建概念` (certified directly, evidence: []).
   * Bumps `ontology_version + 1`.
   */
  createConcept(input: CreateConceptRequest): Promise<ConceptWriteResponse> {
    return this.enqueue(() => createConceptImpl(this, input));
  }

  /**
   * One-way confirmation `pending -> certified` (`确认并落盘`).
   * Embeds discovered `evidence[]` into `concepts/<slug>.md`, removes pending entry,
   * and bumps `ontology_version + 1`.
   */
  confirmConcept(input: ConfirmConceptRequest): Promise<ConceptWriteResponse> {
    return this.enqueue(() => confirmConceptImpl(this, input));
  }

  /**
   * Saves edits to an existing `certified` concept (`PATCH /api/concepts/:id`).
   * - Gate 1: Sandbox check
   * - Gate 2: VAL-01, VAL-03, VAL-05 validation
   * - Gate 3: Pre-write `expected_file_sha256` verification -> 409 CONFLICT_DISK_MODIFIED with conflict { ours, theirs, latest_file_sha256 }
   * - Gate 4: Block-level `## 要点` patching (preserving ALL free body bytes) + atomic write + `ontology_version + 1`
   */
  updateConcept(id: string, input: UpdateConceptRequest): Promise<ConceptWriteResponse> {
    return this.enqueue(() => updateConceptImpl(this, id, input));
  }

  /**
   * Rejects a `pending` concept candidate and atomically appends permanent rejection
   * fingerprints to `ontology/decisions.yaml`.
   * Does NOT bump `ontology_version`.
   */
  rejectPendingConcept(pendingKey: string): Promise<{ rejected: true; entries: DecisionEntry[] }> {
    return this.enqueue(() => rejectPendingConceptImpl(this, pendingKey));
  }

  /**
   * v1.4（ADR-086）：划词 1 击暂存 / 速收模式——仅写 SQLite `pending_concepts`
   * （`origin="manual_selection"`），绝不写真身概念页或用户原 `.md`。
   */
  stashPendingConcept(input: StashPendingConceptRequest): Promise<StashPendingConceptResponse> {
    return this.enqueue(() => stashPendingConceptImpl(this, input));
  }

  /** v1.4 M14c：串行批量确认带完整草稿的待确认概念（未达 VAL-03 记入 skipped）。 */
  batchConfirmPendingConcepts(
    input: BatchPendingKeysRequest,
  ): Promise<BatchConfirmConceptsResponse> {
    return this.enqueue(() => batchConfirmPendingConceptsImpl(this, input));
  }

  /** v1.4 M14c：单次原子写 `decisions.yaml` 批量忽略并级联清派生项（不递增版本）。 */
  batchRejectPendingConcepts(input: BatchPendingKeysRequest): Promise<BatchRejectConceptsResponse> {
    return this.enqueue(() => batchRejectPendingConceptsImpl(this, input));
  }

  /**
   * Creates an explicit `certified` relation between two existing `certified` concepts.
   * Enforces VAL-02 (`BROADER` DAG acyclic), VAL-03 (`rationale` required), VAL-04 (valid endpoints).
   * Bumps `ontology_version + 1`.
   */
  createRelation(input: CreateRelationRequest): Promise<CreateRelationResponse> {
    return this.enqueue(() => createRelationImpl(this, input));
  }

  /**
   * Deletes an explicit relation from `ontology/relations.yaml` and bumps `ontology_version + 1`.
   */
  deleteRelation(id: string): Promise<DeleteRelationResponse> {
    return this.enqueue(() => deleteRelationImpl(this, id));
  }

  /**
   * M9：采纳同义归并组（`merge_pending` 仅派生层；`attach_certified` 单文件原子写追加
   * 别名与出处并 `+1`）。经本队列串行执行，防与发现管线/概念写并发互踩。
   */
  acceptCluster(clusterId: string, input: ClusterAcceptRequest): Promise<ClusterAcceptResponse> {
    return this.enqueue(() => acceptClusterImpl(this, clusterId, input));
  }

  /**
   * M9：确认 AI 候选关系落盘 `relations.yaml`（VAL-04 + VAL-02 判环，`ai_confirmed`，
   * `+1`），并清派生候选。
   */
  confirmPendingRelation(
    pendingRelId: string,
    input: PendingRelationConfirmRequest,
  ): Promise<PendingRelationConfirmResponse> {
    return this.enqueue(() => confirmPendingRelationImpl(this, pendingRelId, input));
  }

  /**
   * M9：忽略 AI 候选关系（写 `decisions.yaml` 关系永久驳回指纹，永不复活，不递增版本）。
   */
  rejectPendingRelation(pendingRelId: string): Promise<{ rejected: true }> {
    return this.enqueue(() => rejectPendingRelationImpl(this, pendingRelId));
  }

  /**
   * M9：LLM Wiki 正文落盘（双指纹 CAS 409 硬拦截 + `block-patcher` 仅写
   * `## 说明与思考`，`+1`，落盘即销毁草稿）。
   */
  applyWikiDraft(conceptId: string, input: WikiApplyRequest): Promise<ConceptWriteResponse> {
    return this.enqueue(() => applyWikiDraftImpl(this, conceptId, input));
  }

  /**
   * Public locked entry to cascade-clean dangling relations from `ontology/relations.yaml`.
   */
  cleanDanglingRelations(danglingIds: readonly string[]): Promise<AutoCleanedRelation[]> {
    return this.enqueue(() => cleanDanglingRelationsImpl(this, danglingIds));
  }

  /**
   * Registers or updates an active source document entry in `ontology/sources.yaml`.
   * Does NOT bump `ontology_version`.
   */
  upsertSourceDocument(
    entry: SourceDocumentEntry,
    runtimeInfo: {
      readonly content_hash: string;
      readonly status: DocumentSyncStatus;
      readonly content_markdown?: string;
      readonly wikilinks?: WikilinkOccurrence[];
    },
  ): Promise<SourceDocument> {
    return this.enqueue(() => upsertSourceDocumentImpl(this, entry, runtimeInfo));
  }

  /**
   * Updates `acknowledged_hash` to current disk sha256 (`drifted -> synced`).
   * Does NOT bump `ontology_version`.
   */
  acknowledgeSourceDocument(id: string, currentDiskHash: string): Promise<SourceDocument> {
    return this.enqueue(() => acknowledgeSourceDocumentImpl(this, id, currentDiskHash));
  }

  /**
   * Automatically evicts missing source documents from `ontology/sources.yaml`
   * without touching any existing concepts. Does NOT bump `ontology_version`.
   */
  removeMissingSourceDocuments(missingIds: readonly string[]): Promise<string[]> {
    return this.enqueue(() => removeMissingSourceDocumentsImpl(this, missingIds));
  }

  /**
   * Ensures default `ontology/ontology.yaml` exists on disk if not present yet.
   * Useful on initial setup or tests. Does NOT bump version if already present.
   */
  async ensureDefaultOntologyFile(): Promise<OntologyFile> {
    return this.enqueue(async () => {
      const loaded = loadOntologyFile(this.libraryRealDir);
      if (loaded.exists) {
        return loaded.file;
      }
      return this.persistOntologyUnlocked(createDefaultOntologyFile());
    });
  }
}

// Facade re-export: the batch upsert shape is part of Command's public surface
// (consumed by domains/documents inside runExclusive).
export type { SourceDocumentBatchUpsert } from "./command-sources.js";
