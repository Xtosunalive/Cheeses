import {
  CheesesError,
  type ConceptDetailResponse,
  type ConceptRelationView,
  type ConceptWriteResponse,
  type ConfirmConceptRequest,
  type CreateConceptRequest,
  type CreateRelationRequest,
  type CreateRelationResponse,
  type DeleteRelationResponse,
  type Evidence,
  type EvidenceDocumentGroup,
  type EvidenceWithStatus,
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
import type { CommandService } from "../../core/command.js";
import { isPendingEvidenceQuarantined, stripIgnorePathSlashes } from "../../core/ignore-paths.js";
import { loadOntologyFile } from "../../core/loader-truth.js";
import { serializeYamlFile } from "../../core/loader-yaml.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { normalizeIgnorePathPrefix, validateIgnorePathEntry } from "../../core/validator.js";

export class OntologyService {
  private readonly store: ReadModelStore;
  private readonly command: CommandService;

  constructor(store: ReadModelStore, command: CommandService) {
    this.store = store;
    this.command = command;
  }

  private enrichEvidence(evidence: readonly Evidence[]): EvidenceWithStatus[] {
    return evidence.map((ev) => {
      const runtimeDoc = this.store.getDocumentById(ev.document_id);
      return {
        ...ev,
        ...(runtimeDoc ? { relative_path: runtimeDoc.document.relative_path } : {}),
        source_exists: runtimeDoc !== undefined,
        ...(runtimeDoc ? { source_status: runtimeDoc.document.status } : {}),
      };
    });
  }

  private groupEvidenceByDocument(
    evidence: readonly EvidenceWithStatus[],
  ): EvidenceDocumentGroup[] {
    const parseLine = (locator: string): number => {
      const match = /^L?(\d+)$/i.exec(locator.trim());
      return match?.[1] ? Number.parseInt(match[1], 10) : Number.MAX_SAFE_INTEGER;
    };
    const byDoc = new Map<string, EvidenceDocumentGroup>();
    for (const ev of evidence) {
      let group = byDoc.get(ev.document_id);
      if (!group) {
        group = {
          document_id: ev.document_id,
          relative_path: ev.relative_path,
          source_exists: ev.source_exists,
          ...(ev.source_status ? { source_status: ev.source_status } : {}),
          items: [],
        };
        byDoc.set(ev.document_id, group);
      }
      group.items.push(ev);
    }
    const groups = [...byDoc.values()];
    for (const group of groups) {
      group.items.sort((a, b) => parseLine(a.locator) - parseLine(b.locator));
    }
    groups.sort((a, b) => a.relative_path.localeCompare(b.relative_path, "zh-CN"));
    return groups;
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

  listConcepts(query?: ListConceptsQuery): ListConceptsResponse {
    const response = this.store.listConcepts({
      status: query?.status,
      tag: query?.tag,
      domain_id: query?.domain_id,
      group_by: query?.group_by,
      q: query?.q,
    });

    // known_property_keys: union of free-property keys across all valid concepts,
    // deduplicated and sorted, for the AutoComplete property-name completion
    // (contract 07 §2.2 / AC-R2-06). Pending candidates carry no properties.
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

    // M9（契约 07 §2.2）：待确认页签的同义归并建议折叠组（有建议才附，零噪声）。
    // ADR-071 ②：归并组 Fail-Closed 跟随成员隔离——任一成员命中 ignore_paths 即整组
    // 隐藏（避免归并预览泄漏已排除目录的候选名）；取消排除后随成员一并恢复。
    const ignorePaths = this.store.getOntology().ignore_paths;
    const clusters = this.store.listSynonymClusters().filter(
      (cluster) =>
        !cluster.member_pending_keys.some((key) => {
          const member = this.store.getPendingConcept(key);
          return member !== undefined && isPendingEvidenceQuarantined(member.evidence, ignorePaths);
        }),
    );
    return {
      ...response,
      known_property_keys,
      ...(clusters.length > 0 ? { clusters } : {}),
    };
  }

  getConceptDetail(id: string): ConceptDetailResponse {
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

    const enrichedEvidence = this.enrichEvidence(runtime.concept.evidence);
    const allSourcesRemoved =
      enrichedEvidence.length > 0 && enrichedEvidence.every((ev) => !ev.source_exists);
    const piiTagged = runtime.concept.evidence.some(
      (ev) => this.store.getDocumentById(ev.document_id)?.pii_tagged === true,
    );

    // M9（契约 07 §2.2）：候选关系仅挂详情页待审区（图谱主画布 0 渲染）+ 待审 Wiki 草稿
    const pendingRelations = this.store
      .listPendingRelations()
      .filter(
        (rel) =>
          (rel.source_ref_kind === "concept" && rel.source_ref === id) ||
          (rel.target_ref_kind === "concept" && rel.target_ref === id),
      );
    const wikiDraft = this.store.getWikiDraftByConcept(id);

    return {
      concept: runtime.concept,
      file_sha256: runtime.file_sha256,
      free_body_markdown: runtime.free_body_markdown,
      relations,
      evidence: enrichedEvidence,
      evidence_by_document: this.groupEvidenceByDocument(enrichedEvidence),
      ...(runtime.format_error ? { format_error: runtime.format_error } : {}),
      all_sources_removed: allSourcesRemoved,
      ...(piiTagged ? { pii_tagged: true } : {}),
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

  getPendingConceptDetail(pendingKey: string): PendingConceptDetailResponse {
    const resolvedKey = this.resolvePendingKey(pendingKey);
    const pending = this.store.getPendingConcept(resolvedKey);
    if (!pending) {
      throw new CheesesError(404, "NOT_FOUND", "未找到待确认概念候选，请刷新后重试。");
    }

    const enrichedEvidence = this.enrichEvidence(pending.evidence);
    const piiTagged = pending.evidence.some(
      (ev) => this.store.getDocumentById(ev.document_id)?.pii_tagged === true,
    );
    return {
      pending_key: pending.pending_key,
      name: pending.name,
      certification: "pending",
      evidence: enrichedEvidence,
      evidence_by_document: this.groupEvidenceByDocument(enrichedEvidence),
      ...(piiTagged ? { pii_tagged: true } : {}),
      // M9：LLM 候选草稿信息（确认表单预填参考；归并采纳后的次词别名经 suggested_aliases 呈现）
      ...(pending.origin === "llm_discovery" && pending.draft_summary
        ? { draft_summary: pending.draft_summary }
        : {}),
      ...(pending.origin === "llm_discovery" &&
      Object.keys(pending.draft_properties ?? {}).length > 0
        ? { draft_properties: pending.draft_properties ?? {} }
        : {}),
      ...((pending.origin === "llm_discovery" || pending.origin === "wikilink") &&
      pending.draft_aliases &&
      pending.draft_aliases.length > 0
        ? { suggested_aliases: pending.draft_aliases }
        : {}),
    };
  }

  async createConcept(input: CreateConceptRequest): Promise<ConceptWriteResponse> {
    const created = await this.command.createConcept(input);
    this.pruneMatchingPendingConcepts(created.concept.name, created.concept.aliases);
    return created;
  }

  async confirmConcept(input: ConfirmConceptRequest): Promise<ConceptWriteResponse> {
    const resolvedKey = this.resolvePendingKey(input.pending_key);
    const confirmed = await this.command.confirmConcept({
      ...input,
      pending_key: resolvedKey,
    });
    this.pruneMatchingPendingConcepts(confirmed.concept.name, confirmed.concept.aliases);
    return confirmed;
  }

  async updateConcept(id: string, input: UpdateConceptRequest): Promise<ConceptWriteResponse> {
    const updated = await this.command.updateConcept(id, input);
    this.pruneMatchingPendingConcepts(updated.concept.name, updated.concept.aliases);
    return updated;
  }

  async rejectPendingConcept(input: RejectConceptRequest): Promise<RejectConceptResponse> {
    const resolvedKey = this.resolvePendingKey(input.pending_key);
    await this.command.rejectPendingConcept(resolvedKey);
    return { rejected: true };
  }

  async createRelation(input: CreateRelationRequest): Promise<CreateRelationResponse> {
    return this.command.createRelation(input);
  }

  async deleteRelation(id: string): Promise<DeleteRelationResponse> {
    return this.command.deleteRelation(id);
  }

  /**
   * M9：LLM Wiki 正文落盘（契约 07 §2.1 `POST /api/concepts/:id/wiki-apply`）——
   * 双指纹 CAS（409 硬拦截）+ `block-patcher` 仅写 `## 说明与思考`，Command 串行队列。
   */
  async applyWikiDraft(id: string, input: WikiApplyRequest): Promise<ConceptWriteResponse> {
    return this.command.applyWikiDraft(id, input);
  }

  getGraph(query?: GraphQuery): GraphResponse {
    return this.store.getGraph({
      center_id: query?.center_id,
      relation_type: query?.relation_type,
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
   * 经 `command.enqueue + atomicWriteRel` 原子写 `ontology/ontology.yaml`，**不递增
   * ontology_version**（契约 06 §四：修改黑名单不触发 +1）。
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
      await this.command.atomicWriteRel("ontology/ontology.yaml", serializeYamlFile(next));
      this.store.setOntology(next);
      return next;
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
      await this.command.atomicWriteRel("ontology/ontology.yaml", serializeYamlFile(next));
      this.store.setOntology(next);
      return next;
    });

    return { ignore_paths: updated.ignore_paths };
  }
}
