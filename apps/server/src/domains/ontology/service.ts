import {
  type AuthContext,
  CheesesError,
  type ConceptDetailResponse,
  type ConceptObservabilityResponse,
  type ConceptRelationView,
  type ConceptWriteResponse,
  type ConfirmConceptRequest,
  type CreateConceptRequest,
  type CreateRelationRequest,
  type CreateRelationResponse,
  type DeleteRelationResponse,
  type GetSettingsResponse,
  type GraphQuery,
  type GraphResponse,
  type IgnorePathEntry,
  type IgnorePathsResponse,
  type ListConceptsQuery,
  type ListConceptsResponse,
  type PendingConceptDetailResponse,
  type RejectConceptRequest,
  type RejectConceptResponse,
  type UpdateConceptRequest,
  type WikiApplyRequest,
  normalizeTerm,
  relationTypeDisplayName,
} from "@cheeses/shared";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import { isPendingDraftReadyToConfirm } from "../../core/command-pending.js";
import type { CommandService } from "../../core/command.js";
import { stripIgnorePathSlashes } from "../../core/ignore-paths.js";
import { loadOntologyFile } from "../../core/loader-truth.js";
import { type ActorFilter, canActorSeeAuthor } from "../../core/member-source-dirs.js";
import { resolveSuggestedDomainIds } from "../../core/pending-domain-suggestion.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { normalizeIgnorePathPrefix, validateIgnorePathEntry } from "../../core/validator.js";
import {
  listConceptSynonymClustersForDetail,
  listPendingRelationsForConceptDetail,
} from "./concept-cross-user-projection.js";
import { enrichConceptEvidence, groupEvidenceByDocument } from "./evidence-enrichment.js";
import { getConceptObservabilityCore } from "./observability-service.js";
import { listVisibleSynonymClusters } from "./synonym-cluster-visibility.js";

export class OntologyService {
  private readonly store: ReadModelStore;
  private readonly command: CommandService;
  private readonly collab?: CollabSqliteEngine;

  constructor(store: ReadModelStore, command: CommandService, collab?: CollabSqliteEngine) {
    this.store = store;
    this.command = command;
    this.collab = collab;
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

  listConcepts(query?: ListConceptsQuery, actor?: ActorFilter): ListConceptsResponse {
    const response = this.store.listConcepts({
      status: query?.status,
      tag: query?.tag,
      domain_id: query?.domain_id,
      group_by: query?.group_by,
      q: query?.q,
      actor,
    });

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

    // M9：待确认页签同义归并折叠组（ADR-071 ② Fail-Closed 跟随成员隔离，独立 helper）。
    const clusters = listVisibleSynonymClusters(this.store, actor);
    return {
      ...response,
      known_property_keys,
      ...(clusters.length > 0 ? { clusters } : {}),
    };
  }

  getConceptObservability(id: string): ConceptObservabilityResponse {
    return getConceptObservabilityCore(this.store, this.collab, id);
  }

  getConceptDetail(id: string, actor?: ActorFilter): ConceptDetailResponse {
    const runtime = this.store.getConceptById(id);
    if (!runtime) {
      throw new CheesesError(404, "NOT_FOUND", "未找到概念，请刷新后重试。");
    }

    const relations: ConceptRelationView[] = this.store.getRelationsForConcept(id).map((rel) => {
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

    const enrichedEvidence = enrichConceptEvidence(this.store, runtime.concept.evidence, actor);
    const allSourcesRemoved =
      enrichedEvidence.length > 0 && enrichedEvidence.every((ev) => !ev.source_exists);
    const piiTagged = runtime.concept.evidence.some(
      (ev) => this.store.getDocumentById(ev.document_id)?.pii_tagged === true,
    );

    const pendingRelations = listPendingRelationsForConceptDetail(this.store, id, actor);
    const synonymClusters = listConceptSynonymClustersForDetail(this.store, this.collab, id, actor);
    const wikiDraft = this.store.getWikiDraftByConcept(id);

    return {
      concept: runtime.concept,
      file_sha256: runtime.file_sha256,
      free_body_markdown: runtime.free_body_markdown,
      relations,
      evidence: enrichedEvidence,
      evidence_by_document: groupEvidenceByDocument(enrichedEvidence),
      ...(runtime.format_error ? { format_error: runtime.format_error } : {}),
      all_sources_removed: allSourcesRemoved,
      ...(piiTagged ? { pii_tagged: true } : {}),
      ...(synonymClusters.length > 0 ? { synonym_clusters: synonymClusters } : {}),
      ...(pendingRelations.length > 0 ? { pending_relations: pendingRelations } : {}),
      ...(wikiDraft
        ? {
            wiki_draft: {
              draft_id: wikiDraft.draft_id,
              draft_markdown: wikiDraft.draft_markdown,
              draft_sha256: wikiDraft.draft_sha256,
              base_file_sha256: wikiDraft.base_file_sha256,
              suggested_mode: wikiDraft.suggested_mode,
              created_at: wikiDraft.created_at,
            },
          }
        : {}),
    };
  }

  getPendingConceptDetail(pendingKey: string, actor?: ActorFilter): PendingConceptDetailResponse {
    const resolvedKey = this.resolvePendingKey(pendingKey);
    const pending = this.store.getPendingConcept(resolvedKey);
    if (!pending || !canActorSeeAuthor(actor, pending.owner_user_id)) {
      throw new CheesesError(404, "NOT_FOUND", "未找到待确认概念候选，请刷新后重试。");
    }

    const enrichedEvidence = enrichConceptEvidence(this.store, pending.evidence, actor);
    const piiTagged = pending.evidence.some(
      (ev) => this.store.getDocumentById(ev.document_id)?.pii_tagged === true,
    );
    const draftSummary = (pending.draft_summary ?? "").trim();
    const draftKeyPoints = (pending.draft_key_points ?? [])
      .map((point) => point.trim())
      .filter(Boolean);
    const readyToConfirm = isPendingDraftReadyToConfirm(pending); // 单源就绪判据（ADR-096）
    return {
      pending_key: pending.pending_key,
      name: pending.name,
      certification: "pending",
      evidence: enrichedEvidence,
      evidence_by_document: groupEvidenceByDocument(enrichedEvidence),
      ...(piiTagged ? { pii_tagged: true } : {}),
      // M9 / v1.4：LLM 候选草稿信息（简介、要点与自由属性全量预填；归并次词别名经 suggested_aliases 呈现）
      ...(draftSummary.length > 0 ? { draft_summary: pending.draft_summary } : {}),
      ...(draftKeyPoints.length > 0 ? { draft_key_points: draftKeyPoints } : {}),
      ...(Object.keys(pending.draft_properties ?? {}).length > 0
        ? { draft_properties: pending.draft_properties ?? {} }
        : {}),
      ...((pending.origin === "llm_discovery" || pending.origin === "wikilink") &&
      pending.draft_aliases &&
      pending.draft_aliases.length > 0
        ? { suggested_aliases: pending.draft_aliases }
        : {}),
      ready_to_confirm: readyToConfirm,
      // v2.0（ADR-095 ④）：确认表单「所属知识域」预填（读取时推导，与列表分组同口径）
      suggested_domain_ids: resolveSuggestedDomainIds(this.store, pending.evidence, actor),
      // v2.0（M18/ADR-094）：候选归属作者（无主 null），供前端联表 org users 消歧展示
      owner_user_id: pending.owner_user_id ?? null,
    };
  }

  async createConcept(
    input: CreateConceptRequest,
    auth?: AuthContext,
  ): Promise<ConceptWriteResponse> {
    const created = await this.command.createConcept(input, auth);
    this.pruneMatchingPendingConcepts(created.concept.name, created.concept.aliases);
    return created;
  }

  async confirmConcept(
    input: ConfirmConceptRequest,
    auth?: AuthContext,
  ): Promise<ConceptWriteResponse> {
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
    input: UpdateConceptRequest,
    auth?: AuthContext,
  ): Promise<ConceptWriteResponse> {
    const updated = await this.command.updateConcept(id, input, auth);
    this.pruneMatchingPendingConcepts(updated.concept.name, updated.concept.aliases);
    return updated;
  }

  async rejectPendingConcept(
    input: RejectConceptRequest,
    auth?: AuthContext,
  ): Promise<RejectConceptResponse> {
    const resolvedKey = this.resolvePendingKey(input.pending_key);
    const pending = this.store.getPendingConcept(resolvedKey);
    if (pending && !canActorSeeAuthor(auth, pending.owner_user_id)) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "无权忽略其他作者的待确认概念候选。");
    }
    await this.command.rejectPendingConcept(resolvedKey, auth);
    return { rejected: true };
  }

  async createRelation(
    input: CreateRelationRequest,
    auth?: AuthContext,
  ): Promise<CreateRelationResponse> {
    return this.command.createRelation(input, auth);
  }

  async deleteRelation(id: string, auth?: AuthContext): Promise<DeleteRelationResponse> {
    return this.command.deleteRelation(id, auth);
  }

  /**
   * M9：LLM Wiki 正文落盘（契约 07 §2.1 `POST /api/concepts/:id/wiki-apply`）——
   * 双指纹 CAS（409 硬拦截）+ `block-patcher` 仅写 `## 说明与思考`，Command 串行队列。
   */
  async applyWikiDraft(
    id: string,
    input: WikiApplyRequest,
    auth?: AuthContext,
  ): Promise<ConceptWriteResponse> {
    return this.command.applyWikiDraft(id, input, auth);
  }

  getGraph(query?: GraphQuery, actor?: AuthContext): GraphResponse {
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
  getSettingsOverview(watcherEnabled: boolean): GetSettingsResponse {
    return {
      ontology_version: this.store.getMeta().currentOntologyVersion,
      ignore_paths: this.store.getOntology().ignore_paths,
      watcher_enabled: watcherEnabled,
    };
  }

  /**
   * `POST /api/settings/ignore-paths`：新增目录黑名单条目（VAL-06 校验 + 查重 422）。
   * 经 `command.enqueue + persistOntologyUnlocked` 原子写 `ontology/ontology.yaml`（v1.3
   * 起该原语同时完成 access_policy 升级与旧字段清理），**不递增 ontology_version**
   * （契约 06 §四：修改黑名单不触发 +1）。
   */
  async addIgnorePath(input: {
    readonly source_root: string;
    readonly path_prefix: string;
  }): Promise<IgnorePathsResponse> {
    const sourceRoot = input.source_root || "default";
    const normalizedPrefix = normalizeIgnorePathPrefix(input.path_prefix);
    validateIgnorePathEntry(
      { source_root: sourceRoot, path_prefix: normalizedPrefix },
      this.store.getOntology().source_roots,
    );

    const entry: IgnorePathEntry = {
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
  }): Promise<IgnorePathsResponse> {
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
