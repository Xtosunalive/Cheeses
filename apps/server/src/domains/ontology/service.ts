import type * as Shared from "@cheeses/shared";
import { CheesesError, normalizeTerm, relationTypeDisplayName } from "@cheeses/shared";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { CommandService } from "../../core/command.js";
import { stripIgnorePathSlashes } from "../../core/ignore-paths.js";
import { loadOntologyFile } from "../../core/loader-truth.js";
import { type ActorFilter, canActorSeeAuthor } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { normalizeIgnorePathPrefix, validateIgnorePathEntry } from "../../core/validator.js";
import { enrichConceptEvidence, groupEvidenceByDocument } from "./evidence-enrichment.js";
import {
  attachEvidenceFreshness,
  enrichConceptCardsFreshness,
  refreshConceptEvidenceAction,
} from "./evidence-freshness-service.js";
import { getConceptObservabilityCore } from "./observability-service.js";
import {
  type ReadyL0AtLineLookup,
  batchConfirmPendingConceptsAction,
  batchRejectPendingConceptsAction,
  enrichPendingCardsReadiness,
  getPendingConceptDetailAction,
  stashPendingConceptAction,
} from "./pending-concepts-service.js";

export class OntologyService {
  private readonly store: ReadModelStore;
  private readonly command: CommandService;
  private readonly collab?: CollabSqliteEngine;
  private readyL0AtLineLookup?: ReadyL0AtLineLookup;

  constructor(store: ReadModelStore, command: CommandService, collab?: CollabSqliteEngine) {
    this.store = store;
    this.command = command;
    this.collab = collab;
  }

  setReadyL0AtLineLookup(lookup: ReadyL0AtLineLookup): void {
    this.readyL0AtLineLookup = lookup;
  }

  private pruneMatchingPendingConcepts(name: string, aliases: readonly string[]): void {
    const keysToPrune = [name, ...aliases].map(normalizeTerm).filter((k) => k.length > 0);
    for (const key of keysToPrune) {
      if (this.store.getPendingConcept(key)) {
        this.store.removePendingConcept(key);
      }
    }
  }

  private resolvePendingKey(rawKey: string): string {
    if (this.store.getPendingConcept(rawKey)) {
      return rawKey;
    }
    const normalized = normalizeTerm(rawKey);
    if (this.store.getPendingConcept(normalized)) {
      return normalized;
    }
    return rawKey;
  }

  listConcepts(query?: Shared.ListConceptsQuery, actor?: ActorFilter): Shared.ListConceptsResponse {
    const response = enrichConceptCardsFreshness(
      this.store,
      enrichPendingCardsReadiness(
        this.store,
        this.store.listConcepts({
          status: query?.status,
          tag: query?.tag,
          domain_id: query?.domain_id,
          group_by: query?.group_by,
          q: query?.q,
          actor,
        }),
        actor,
        this.readyL0AtLineLookup,
      ),
      actor,
    );

    // known_property_keys: union of free-property keys across valid concepts, dedup+sorted,
    // for the AutoComplete property-name completion (contract 07 §2.2 / AC-R2-06).
    const propertyKeySet = new Set<string>();
    for (const record of this.store.conceptsById.values()) {
      if (record.concept.format_status !== "valid") {
        continue;
      }
      for (const key of Object.keys(record.concept.properties)) {
        propertyKeySet.add(key);
      }
    }
    const known_property_keys = [...propertyKeySet].sort((a, b) => a.localeCompare(b));

    return {
      ...response,
      known_property_keys,
    };
  }

  getConceptObservability(id: string): Shared.ConceptObservabilityResponse {
    return getConceptObservabilityCore(this.store, this.collab, id);
  }

  getConceptDetail(id: string, actor?: ActorFilter): Shared.ConceptDetailResponse {
    const runtime = this.store.getConceptById(id);
    if (!runtime) {
      throw new CheesesError(404, "NOT_FOUND", "未找到概念，请刷新后重试。");
    }

    const relations: Shared.ConceptRelationView[] = this.store
      .getRelationsForConcept(id)
      .map((rel) => {
        const isOutgoing = rel.source_id === id;
        const peerId = isOutgoing ? rel.target_id : rel.source_id;
        const peerName = this.store.getConceptById(peerId)?.concept.name ?? peerId;
        return {
          ...rel,
          direction: isOutgoing ? "outgoing" : "incoming",
          peer_id: peerId,
          peer_name: peerName,
          relation_display_name: relationTypeDisplayName(rel.relation_type),
        };
      });

    const baseEvidence = enrichConceptEvidence(this.store, runtime.concept.evidence, actor);
    const { evidence, freshness } = attachEvidenceFreshness(this.store, baseEvidence, actor);
    const updatedAt = this.store.conceptUpdatedAtOf?.(id);
    const piiTagged = runtime.concept.evidence.some(
      (ev) => this.store.getDocumentById(ev.document_id)?.pii_tagged === true,
    );
    return {
      concept: runtime.concept,
      file_sha256: runtime.file_sha256,
      free_body_markdown: runtime.free_body_markdown,
      relations,
      evidence,
      evidence_by_document: groupEvidenceByDocument(evidence),
      ...(runtime.format_error ? { format_error: runtime.format_error } : {}),
      all_sources_removed: evidence.length > 0 && evidence.every((ev) => !ev.source_exists),
      freshness,
      ...(updatedAt ? { updated_at: updatedAt } : {}),
      ...(piiTagged ? { pii_tagged: true } : {}),
    };
  }

  getPendingConceptDetail(
    pendingKey: string,
    actor?: ActorFilter,
  ): Shared.PendingConceptDetailResponse {
    return getPendingConceptDetailAction(
      this.store,
      this.resolvePendingKey(pendingKey),
      actor,
      this.readyL0AtLineLookup,
    );
  }

  async createConcept(
    input: Shared.CreateConceptRequest,
    auth?: Shared.AuthContext,
  ): Promise<Shared.ConceptWriteResponse> {
    const created = await this.command.createConcept(input, auth, auth);
    this.pruneMatchingPendingConcepts(created.concept.name, created.concept.aliases);
    return created;
  }

  async confirmConcept(
    input: Shared.ConfirmConceptRequest,
    auth?: Shared.AuthContext,
  ): Promise<Shared.ConceptWriteResponse> {
    const resolvedKey = this.resolvePendingKey(input.pending_key);
    const pending = this.store.getPendingConcept(resolvedKey);
    if (pending && !canActorSeeAuthor(auth, pending.owner_user_id)) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "无权确认其他作者的待确认概念候选。");
    }
    const confirmed = await this.command.confirmConcept(
      {
        ...input,
        pending_key: resolvedKey,
      },
      auth,
    );
    this.pruneMatchingPendingConcepts(confirmed.concept.name, confirmed.concept.aliases);
    return confirmed;
  }

  async updateConcept(
    id: string,
    input: Shared.UpdateConceptRequest,
    auth?: Shared.AuthContext,
  ): Promise<Shared.ConceptWriteResponse> {
    const updated = await this.command.updateConcept(id, input, auth);
    this.pruneMatchingPendingConcepts(updated.concept.name, updated.concept.aliases);
    return updated;
  }

  refreshConceptEvidence(
    id: string,
    input: Shared.RefreshConceptEvidenceRequest,
    auth: Shared.AuthContext,
  ): Promise<Shared.ConceptWriteResponse> {
    return refreshConceptEvidenceAction(this.store, this.command, id, input, auth);
  }

  async rejectPendingConcept(
    input: Shared.RejectConceptRequest,
    auth?: Shared.AuthContext,
  ): Promise<Shared.RejectConceptResponse> {
    const resolvedKey = this.resolvePendingKey(input.pending_key);
    const pending = this.store.getPendingConcept(resolvedKey);
    if (pending && !canActorSeeAuthor(auth, pending.owner_user_id)) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "无权忽略其他作者的待确认概念候选。");
    }
    await this.command.rejectPendingConcept(resolvedKey, auth);
    return { rejected: true };
  }

  async createRelation(
    input: Shared.CreateRelationRequest,
    auth?: Shared.AuthContext,
  ): Promise<Shared.CreateRelationResponse> {
    return this.command.createRelation(input, auth);
  }

  async deleteRelation(
    id: string,
    auth?: Shared.AuthContext,
  ): Promise<Shared.DeleteRelationResponse> {
    return this.command.deleteRelation(id, auth);
  }

  stashPendingConcept(
    input: Shared.StashPendingConceptRequest,
    auth: Shared.AuthContext,
  ): Promise<Shared.StashPendingConceptResponse> {
    return stashPendingConceptAction(this.store, this.command, input, auth);
  }

  batchConfirmPendingConcepts(
    input: Shared.BatchPendingKeysRequest,
    auth: Shared.AuthContext,
  ): Promise<Shared.BatchConfirmConceptsResponse> {
    return batchConfirmPendingConceptsAction(
      this.store,
      this.command,
      input,
      auth,
      this.readyL0AtLineLookup,
    );
  }

  batchRejectPendingConcepts(
    input: Shared.BatchPendingKeysRequest,
    auth: Shared.AuthContext,
  ): Promise<Shared.BatchRejectConceptsResponse> {
    return batchRejectPendingConceptsAction(this.store, this.command, input, auth);
  }

  getGraph(query?: Shared.GraphQuery, actor?: Shared.AuthContext): Shared.GraphResponse {
    return this.store.getGraph({
      center_id: query?.center_id,
      relation_type: query?.relation_type,
      actor,
    });
  }

  /**
   * `GET /api/settings`（契约 07 §2.2）：治理配置总览（黑名单条目 + 监听偏好 +
   * 当前 ontology_version）。黑名单/监听变更不递增 ontology_version（契约 06 §四）。
   */
  getSettingsOverview(watcherEnabled: boolean): Shared.GetSettingsResponse {
    return {
      ontology_version: this.store.getMeta().currentOntologyVersion,
      ignore_paths: this.store.getOntology().ignore_paths,
      watcher_enabled: watcherEnabled,
    };
  }

  /** `POST /api/settings/ignore-paths`：新增目录黑名单条目（VAL-06 + 查重 422，不递增 ontology_version）。 */
  async addIgnorePath(input: {
    readonly source_root: string;
    readonly path_prefix: string;
  }): Promise<Shared.IgnorePathsResponse> {
    const sourceRoot = input.source_root || "default";
    const normalizedPrefix = normalizeIgnorePathPrefix(input.path_prefix);
    validateIgnorePathEntry(
      { source_root: sourceRoot, path_prefix: normalizedPrefix },
      this.store.getOntology().source_roots,
    );

    const entry: Shared.IgnorePathEntry = {
      source_root: sourceRoot,
      path_prefix: normalizedPrefix,
      added_at: new Date().toISOString(),
    };

    const updated = await this.command.enqueue(async () => {
      const loaded = loadOntologyFile(this.command.libraryRealDir);
      const current = loaded.exists ? loaded.file : this.store.getOntology();
      const duplicate = current.ignore_paths.some(
        (existing) =>
          (existing.source_root ?? "default") === sourceRoot &&
          stripIgnorePathSlashes(existing.path_prefix) === normalizedPrefix,
      );
      if (duplicate) {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          `排除目录中已存在相同条目「${normalizedPrefix}」，无需重复添加。`,
          {
            details: [{ rule: "VAL-06", field: "path_prefix", message: "ignore_paths 条目重复" }],
            remediation: "请直接使用既有排除目录条目，或先取消排除后重新添加。",
          },
        );
      }
      const next: typeof current = {
        ...current,
        ignore_paths: [...current.ignore_paths, entry],
      };
      // 经 Command 升级原语落盘：旧库缺 access_policy 时在同一原子写内完成 v1.3 升级
      return this.command.persistOntologyUnlocked(next);
    });

    return { ignore_paths: updated.ignore_paths };
  }

  /**
   * `DELETE /api/settings/ignore-paths`：移除目录黑名单条目（不存在返 404）。
   * 同样不递增 ontology_version；已冻结文档的 sources.yaml 条目由扫描内核保留，
   * 移出后的漂移重算由调用方触发的 `blacklist_change` 同步完成。
   */
  async removeIgnorePath(input: {
    readonly source_root: string;
    readonly path_prefix: string;
  }): Promise<Shared.IgnorePathsResponse> {
    const sourceRoot = input.source_root || "default";
    const normalizedPrefix = normalizeIgnorePathPrefix(input.path_prefix);

    const updated = await this.command.enqueue(async () => {
      const loaded = loadOntologyFile(this.command.libraryRealDir);
      const current = loaded.exists ? loaded.file : this.store.getOntology();
      const remaining = current.ignore_paths.filter(
        (existing) =>
          !(
            (existing.source_root ?? "default") === sourceRoot &&
            stripIgnorePathSlashes(existing.path_prefix) === normalizedPrefix
          ),
      );
      if (remaining.length === current.ignore_paths.length) {
        throw new CheesesError(
          404,
          "NOT_FOUND",
          `排除目录中不存在条目「${normalizedPrefix}」，无法取消排除。`,
          {
            details: [{ field: "path_prefix", message: "ignore_paths 条目不存在" }],
            remediation: "请刷新文档树底部的「已排除目录」列表后重试。",
          },
        );
      }
      const next: typeof current = { ...current, ignore_paths: remaining };
      // 经 Command 升级原语落盘：旧库缺 access_policy 时在同一原子写内完成 v1.3 升级
      return this.command.persistOntologyUnlocked(next);
    });

    return { ignore_paths: updated.ignore_paths };
  }
}
