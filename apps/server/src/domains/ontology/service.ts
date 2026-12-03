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
  type EvidenceWithStatus,
  type GraphQuery,
  type GraphResponse,
  type ListConceptsQuery,
  type ListConceptsResponse,
  type PendingConceptDetailResponse,
  RELATION_TYPE_DISPLAY_NAMES,
  type RejectConceptRequest,
  type RejectConceptResponse,
  type UpdateConceptRequest,
  normalizeTerm,
} from "@cheeses/shared";
import type { CommandService } from "../../core/command.js";
import type { ReadModelStore } from "../../core/read-model.js";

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

    return { ...response, known_property_keys };
  }

  getConceptDetail(id: string): ConceptDetailResponse {
    const runtime = this.store.getConceptById(id);
    if (!runtime) {
      throw new CheesesError(404, "NOT_FOUND", `未找到概念 "${id}"。`);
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
        relation_display_name: RELATION_TYPE_DISPLAY_NAMES[rel.relation_type],
      };
    });

    const enrichedEvidence = this.enrichEvidence(runtime.concept.evidence);
    const allSourcesRemoved =
      enrichedEvidence.length > 0 && enrichedEvidence.every((ev) => !ev.source_exists);

    return {
      concept: runtime.concept,
      file_sha256: runtime.file_sha256,
      free_body_markdown: runtime.free_body_markdown,
      relations,
      evidence: enrichedEvidence,
      ...(runtime.format_error ? { format_error: runtime.format_error } : {}),
      all_sources_removed: allSourcesRemoved,
    };
  }

  getPendingConceptDetail(pendingKey: string): PendingConceptDetailResponse {
    const resolvedKey = this.resolvePendingKey(pendingKey);
    const pending = this.store.getPendingConcept(resolvedKey);
    if (!pending) {
      throw new CheesesError(404, "NOT_FOUND", `未找到待确认概念候选 "${pendingKey}"。`);
    }

    return {
      pending_key: pending.pending_key,
      name: pending.name,
      certification: "pending",
      evidence: this.enrichEvidence(pending.evidence),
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

  getGraph(query?: GraphQuery): GraphResponse {
    return this.store.getGraph({
      center_id: query?.center_id,
      relation_type: query?.relation_type,
    });
  }
}
