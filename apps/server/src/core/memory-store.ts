import fs from "node:fs";
import path from "node:path";
import {
  type AutoCleanedRelation,
  type Concept,
  type ConceptCard,
  type ConceptStatusFilter,
  type DecisionEntry,
  type FormatError,
  type GraphEdge,
  type GraphNode,
  type GraphResponse,
  type ListConceptsResponse,
  type OntologyFile,
  type PendingConcept,
  RELATION_TYPE_DISPLAY_NAMES,
  type RebuildIndexResponse,
  type Relation,
  type RelationType,
  type SourceDocument,
  type WikilinkOccurrence,
  normalizeTerm,
} from "@cheeses/shared";
import { assertPathInSandbox } from "../boot/sandbox.js";
import {
  createDefaultOntologyFile,
  loadAllConcepts,
  loadDecisionsFile,
  loadOntologyFile,
  loadRelationsFile,
  loadSourcesFile,
  sha256Hex,
} from "./loader.js";

export interface RuntimeDocument {
  readonly document: SourceDocument;
  readonly content_markdown?: string;
  readonly wikilinks: WikilinkOccurrence[];
}

export interface RuntimeConcept {
  readonly concept: Concept;
  readonly file_sha256: string;
  readonly free_body_markdown: string;
  readonly format_error?: FormatError;
  readonly has_key_points_heading: boolean;
}

export type RuntimeRelation = Relation;

export interface ReadModelMeta {
  libraryDirName: string;
  currentOntologyVersion: number;
  lastScannedAt: string | null;
  loadError: string | null;
}

export interface RebuildFromDiskOptions {
  /**
   * Optional callback invoked via Command when dangling relations are detected on disk,
   * ensuring all truth writes strictly go through Command (Iron Rule 1).
   */
  cleanDanglingRelations?: (danglingIds: readonly string[]) => Promise<AutoCleanedRelation[]>;
}

export interface RebuildFromDiskResult extends RebuildIndexResponse {
  readonly missing_document_ids: string[];
  readonly load_error: string | null;
}

/**
 * Swappable ReadModelStore boundary (docs/02 §二).
 * 0.1 uses pure in-memory MemoryReadModelStore; 0.2 swaps in SqliteFtsReadModelStore
 * with zero changes to domain services or HTTP routes.
 */
export interface ReadModelStore {
  readonly documentsById: Map<string, RuntimeDocument>;
  readonly conceptsById: Map<string, RuntimeConcept>;
  readonly pendingConcepts: Map<string, PendingConcept>;
  readonly relationsById: Map<string, RuntimeRelation>;
  readonly meta: ReadModelMeta;

  rebuildFromDisk(options?: RebuildFromDiskOptions): Promise<RebuildFromDiskResult>;

  getMeta(): ReadModelMeta;
  getOntology(): OntologyFile;
  setOntology(ontology: OntologyFile): void;
  getDecisions(): DecisionEntry[];
  setDecisions(decisions: DecisionEntry[]): void;

  setOntologyVersion(version: number): void;
  setLastScannedAt(iso: string): void;
  setLoadError(message: string | null): void;

  listConcepts(filter?: {
    status?: ConceptStatusFilter;
    tag?: string;
    q?: string;
  }): ListConceptsResponse;
  getConceptById(id: string): RuntimeConcept | undefined;
  setRuntimeConcept(record: RuntimeConcept): void;
  removeRuntimeConcept(id: string): void;

  getPendingConcept(pendingKey: string): PendingConcept | undefined;
  listPendingConcepts(): PendingConcept[];
  setPendingConcepts(items: readonly PendingConcept[]): void;
  upsertPendingConcept(item: PendingConcept): void;
  removePendingConcept(pendingKey: string): void;

  listDocuments(filter?: { drifted_only?: boolean; q?: string }): RuntimeDocument[];
  getDocumentById(id: string): RuntimeDocument | undefined;
  getDocumentByRelPath(relPath: string): RuntimeDocument | undefined;
  setRuntimeDocument(doc: RuntimeDocument): void;
  removeRuntimeDocument(id: string): void;

  listRelations(): RuntimeRelation[];
  getRelationById(id: string): RuntimeRelation | undefined;
  getRelationsForConcept(conceptId: string): RuntimeRelation[];
  setRuntimeRelation(rel: RuntimeRelation): void;
  removeRuntimeRelation(id: string): void;

  getGraph(options?: { center_id?: string; relation_type?: RelationType }): GraphResponse;
}

export class MemoryReadModelStore implements ReadModelStore {
  readonly documentsById = new Map<string, RuntimeDocument>();
  readonly conceptsById = new Map<string, RuntimeConcept>();
  readonly pendingConcepts = new Map<string, PendingConcept>();
  readonly relationsById = new Map<string, RuntimeRelation>();
  readonly meta: ReadModelMeta;

  private readonly libraryRealDir: string;
  private ontology: OntologyFile = createDefaultOntologyFile();
  private decisions: DecisionEntry[] = [];

  constructor(libraryRealDir: string) {
    this.libraryRealDir = libraryRealDir;
    this.meta = {
      libraryDirName: path.basename(libraryRealDir),
      currentOntologyVersion: 1,
      lastScannedAt: null,
      loadError: null,
    };
  }

  getMeta(): ReadModelMeta {
    return { ...this.meta };
  }

  getOntology(): OntologyFile {
    return this.ontology;
  }

  setOntology(ontology: OntologyFile): void {
    this.ontology = ontology;
    if (ontology.ontology_version > this.meta.currentOntologyVersion) {
      this.meta.currentOntologyVersion = ontology.ontology_version;
    }
  }

  getDecisions(): DecisionEntry[] {
    return [...this.decisions];
  }

  setDecisions(decisions: DecisionEntry[]): void {
    this.decisions = [...decisions];
  }

  setOntologyVersion(version: number): void {
    this.meta.currentOntologyVersion = version;
    this.ontology = {
      ...this.ontology,
      ontology_version: version,
    };
  }

  setLastScannedAt(iso: string): void {
    this.meta.lastScannedAt = iso;
  }

  setLoadError(message: string | null): void {
    this.meta.loadError = message;
  }

  /**
   * Clears all in-memory projections and rebuilds completely from disk truth files.
   * - Self-heals `ontology_version` to `max(ontology.yaml, relations.yaml, concepts/*.md)`.
   * - Detects dangling relations pointing to deleted concepts and delegates atomic cleanup
   *   via `options.cleanDanglingRelations` (Command).
   * - Records `meta.loadError` on unreadable disk / broken truth YAML (anti-fake-zero).
   */
  async rebuildFromDisk(options?: RebuildFromDiskOptions): Promise<RebuildFromDiskResult> {
    const previousConcepts = [...this.conceptsById.values()].map((rec) => ({
      id: rec.concept.id,
      note_path: rec.concept.note_path,
    }));

    this.documentsById.clear();
    this.conceptsById.clear();
    this.pendingConcepts.clear();
    this.relationsById.clear();
    this.decisions = [];
    this.meta.loadError = null;

    const missingDocumentIds: string[] = [];

    try {
      // Verify vault directory is still readable (anti-fake-zero)
      const rootStat = fs.statSync(this.libraryRealDir);
      if (!rootStat.isDirectory()) {
        throw new Error("知识库根目录不可用或不是目录。");
      }

      const { file: ontologyFile } = loadOntologyFile(this.libraryRealDir);
      const { file: relationsFile } = loadRelationsFile(this.libraryRealDir);
      const { file: sourcesFile } = loadSourcesFile(this.libraryRealDir);
      const { file: decisionsFile } = loadDecisionsFile(this.libraryRealDir);
      const loadedConcepts = loadAllConcepts(this.libraryRealDir);

      this.ontology = ontologyFile;
      this.decisions = decisionsFile.decisions;

      // Self-heal ontology_version to max across ontology.yaml, relations.yaml, and all valid concept pages
      let maxVersion = Math.max(ontologyFile.ontology_version, relationsFile.ontology_version);
      for (const rec of loadedConcepts) {
        this.conceptsById.set(rec.concept.id, rec);
        if (rec.concept.format_status === "valid" && rec.concept.ontology_version > maxVersion) {
          maxVersion = rec.concept.ontology_version;
        }
      }
      this.meta.currentOntologyVersion = maxVersion;
      this.ontology = {
        ...ontologyFile,
        ontology_version: maxVersion,
      };

      const currentConceptPaths = new Set(
        [...this.conceptsById.values()].map((rec) => rec.concept.note_path),
      );
      const autoRemovedConcepts = previousConcepts
        .filter(
          (prev) => !this.conceptsById.has(prev.id) && !currentConceptPaths.has(prev.note_path),
        )
        .map((prev) => prev.note_path)
        .sort((a, b) => a.localeCompare(b));

      // Load active documents and compute synced/drifted status against current disk bytes
      for (const entry of sourcesFile.documents) {
        const absPath = assertPathInSandbox(this.libraryRealDir, entry.relative_path);
        if (!fs.existsSync(absPath)) {
          missingDocumentIds.push(entry.id);
          continue;
        }
        const raw = fs.readFileSync(absPath, "utf8");
        const contentHash = sha256Hex(raw);
        const status = contentHash === entry.acknowledged_hash ? "synced" : "drifted";
        this.documentsById.set(entry.id, {
          document: {
            ...entry,
            content_hash: contentHash,
            status,
          },
          content_markdown: raw,
          wikilinks: [],
        });
      }

      // Load relations and detect any dangling edges (endpoint concept deleted in Obsidian)
      const danglingRelations: Relation[] = [];
      for (const rel of relationsFile.relations) {
        const hasSource = this.conceptsById.has(rel.source_id);
        const hasTarget = this.conceptsById.has(rel.target_id);
        if (!hasSource || !hasTarget) {
          danglingRelations.push(rel);
        } else {
          this.relationsById.set(rel.id, rel);
        }
      }

      let autoCleanedRelations: AutoCleanedRelation[] = [];
      if (danglingRelations.length > 0) {
        if (options?.cleanDanglingRelations) {
          autoCleanedRelations = await options.cleanDanglingRelations(
            danglingRelations.map((r) => r.id),
          );
        } else {
          autoCleanedRelations = danglingRelations.map((r) => ({
            id: r.id,
            source_id: r.source_id,
            target_id: r.target_id,
            relation_type: r.relation_type,
            reason: "关联概念页已不存在，自动清理悬空关系",
          }));
        }
      }

      return {
        concepts_count: this.conceptsById.size,
        relations_count: this.relationsById.size,
        documents_count: this.documentsById.size,
        auto_removed_concepts: autoRemovedConcepts,
        auto_cleaned_relations: autoCleanedRelations,
        ontology_version: this.meta.currentOntologyVersion,
        missing_document_ids: missingDocumentIds,
        load_error: null,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.meta.loadError = message;
      return {
        concepts_count: 0,
        relations_count: 0,
        documents_count: 0,
        auto_removed_concepts: [],
        auto_cleaned_relations: [],
        ontology_version: this.meta.currentOntologyVersion,
        missing_document_ids: [],
        load_error: message,
      };
    }
  }

  getConceptById(id: string): RuntimeConcept | undefined {
    return this.conceptsById.get(id);
  }

  setRuntimeConcept(record: RuntimeConcept): void {
    this.conceptsById.set(record.concept.id, record);
  }

  removeRuntimeConcept(id: string): void {
    this.conceptsById.delete(id);
  }

  getPendingConcept(pendingKey: string): PendingConcept | undefined {
    return this.pendingConcepts.get(pendingKey);
  }

  listPendingConcepts(): PendingConcept[] {
    return [...this.pendingConcepts.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  setPendingConcepts(items: readonly PendingConcept[]): void {
    this.pendingConcepts.clear();
    for (const item of items) {
      this.pendingConcepts.set(item.pending_key, item);
    }
  }

  upsertPendingConcept(item: PendingConcept): void {
    this.pendingConcepts.set(item.pending_key, item);
  }

  removePendingConcept(pendingKey: string): void {
    this.pendingConcepts.delete(pendingKey);
  }

  listDocuments(filter?: { drifted_only?: boolean; q?: string }): RuntimeDocument[] {
    const query = filter?.q ? normalizeTerm(filter.q) : "";
    const results: RuntimeDocument[] = [];
    for (const runtimeDoc of this.documentsById.values()) {
      if (filter?.drifted_only && runtimeDoc.document.status !== "drifted") {
        continue;
      }
      if (query) {
        const hay = normalizeTerm(
          `${runtimeDoc.document.title} ${runtimeDoc.document.relative_path}`,
        );
        if (!hay.includes(query)) {
          continue;
        }
      }
      results.push(runtimeDoc);
    }
    return results.sort((a, b) => a.document.relative_path.localeCompare(b.document.relative_path));
  }

  getDocumentById(id: string): RuntimeDocument | undefined {
    return this.documentsById.get(id);
  }

  getDocumentByRelPath(relPath: string): RuntimeDocument | undefined {
    for (const doc of this.documentsById.values()) {
      if (doc.document.relative_path === relPath) {
        return doc;
      }
    }
    return undefined;
  }

  setRuntimeDocument(doc: RuntimeDocument): void {
    this.documentsById.set(doc.document.id, doc);
  }

  removeRuntimeDocument(id: string): void {
    this.documentsById.delete(id);
  }

  listRelations(): RuntimeRelation[] {
    return [...this.relationsById.values()];
  }

  getRelationById(id: string): RuntimeRelation | undefined {
    return this.relationsById.get(id);
  }

  getRelationsForConcept(conceptId: string): RuntimeRelation[] {
    const out: RuntimeRelation[] = [];
    for (const rel of this.relationsById.values()) {
      if (rel.source_id === conceptId || rel.target_id === conceptId) {
        out.push(rel);
      }
    }
    return out;
  }

  setRuntimeRelation(rel: RuntimeRelation): void {
    this.relationsById.set(rel.id, rel);
  }

  removeRuntimeRelation(id: string): void {
    this.relationsById.delete(id);
  }

  listConcepts(filter?: {
    status?: ConceptStatusFilter;
    tag?: string;
    q?: string;
  }): ListConceptsResponse {
    const status = filter?.status ?? "all";
    const tagFilter = filter?.tag?.trim() || "";
    const query = filter?.q ? normalizeTerm(filter.q) : "";

    let certifiedCount = 0;
    let invalidCount = 0;
    const pendingCount = this.pendingConcepts.size;
    const tagSet = new Set<string>();

    const allCards: ConceptCard[] = [];

    for (const rec of this.conceptsById.values()) {
      const c = rec.concept;
      if (c.format_status === "invalid") {
        invalidCount++;
      } else if (c.certification === "certified") {
        certifiedCount++;
      }

      for (const t of c.tags) {
        tagSet.add(t);
      }

      const relCount = this.getRelationsForConcept(c.id).length;
      const hasDriftedSource = c.evidence.some((ev) => {
        const doc = this.documentsById.get(ev.document_id);
        return doc?.document.status === "drifted";
      });

      allCards.push({
        id: c.id,
        name: c.name,
        aliases: c.aliases,
        summary: c.summary,
        key_points_preview: c.key_points.slice(0, 3),
        tags: c.tags,
        certification: c.certification,
        format_status: c.format_status,
        ...(rec.format_error ? { format_error: rec.format_error } : {}),
        note_path: c.note_path,
        properties_count: Object.keys(c.properties).length,
        relations_count: relCount,
        evidence_count: c.evidence.length,
        ...(c.evidence[0]
          ? {
              first_evidence_excerpt: c.evidence[0].excerpt,
              first_evidence_path:
                this.documentsById.get(c.evidence[0].document_id)?.document.relative_path ??
                c.evidence[0].relative_path,
            }
          : {}),
        has_drifted_source: hasDriftedSource,
      });
    }

    for (const pending of this.pendingConcepts.values()) {
      const hasDriftedSource = pending.evidence.some((ev) => {
        const doc = this.documentsById.get(ev.document_id);
        return doc?.document.status === "drifted";
      });

      allCards.push({
        id: pending.pending_key,
        pending_key: pending.pending_key,
        name: pending.name,
        aliases: [],
        summary: "",
        key_points_preview: [],
        tags: [],
        certification: "pending",
        format_status: "valid",
        note_path: "",
        properties_count: 0,
        relations_count: 0,
        evidence_count: pending.evidence.length,
        ...(pending.evidence[0]
          ? {
              first_evidence_excerpt: pending.evidence[0].excerpt,
              first_evidence_path: pending.evidence[0].relative_path,
            }
          : {}),
        has_drifted_source: hasDriftedSource,
      });
    }

    const filtered = allCards.filter((card) => {
      if (status === "pending" && card.certification !== "pending") {
        return false;
      }
      if (
        status === "certified" &&
        (card.certification !== "certified" || card.format_status !== "valid")
      ) {
        return false;
      }
      if (status === "invalid" && card.format_status !== "invalid") {
        return false;
      }
      if (tagFilter && !card.tags.includes(tagFilter)) {
        return false;
      }
      if (query) {
        const searchable = normalizeTerm(
          [
            card.name,
            ...card.aliases,
            card.summary,
            ...card.key_points_preview,
            ...card.tags,
            card.first_evidence_excerpt ?? "",
          ].join(" "),
        );
        if (!searchable.includes(query)) {
          return false;
        }
      }
      return true;
    });

    // Sort: invalid first (when viewing invalid/all? keep certified/pending clear: sort by name)
    filtered.sort((a, b) => {
      if (a.format_status !== b.format_status) {
        return a.format_status === "invalid" ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });

    return {
      items: filtered,
      counts: {
        all: certifiedCount + pendingCount + invalidCount,
        pending: pendingCount,
        certified: certifiedCount,
        invalid: invalidCount,
      },
      tags: [...tagSet].sort((a, b) => a.localeCompare(b)),
    };
  }

  /**
   * 1-hop graph projection strictly adhering to the No-Fake-Edges Law:
   * ONLY `certified` + `valid` concepts and ONLY explicit relations from `relations.yaml`.
   * Never synthesizes edges from shared tags, shared properties, or document co-occurrence.
   */
  getGraph(options?: { center_id?: string; relation_type?: RelationType }): GraphResponse {
    const validCertified = new Map<string, Concept>();
    for (const rec of this.conceptsById.values()) {
      if (rec.concept.certification === "certified" && rec.concept.format_status === "valid") {
        validCertified.set(rec.concept.id, rec.concept);
      }
    }

    const toGraphNode = (c: Concept, isCenter?: boolean): GraphNode => {
      const firstEv = c.evidence[0];
      const runtimeFirstDoc = firstEv ? this.documentsById.get(firstEv.document_id) : undefined;
      return {
        id: c.id,
        name: c.name,
        aliases: c.aliases,
        summary: c.summary,
        key_points: c.key_points.slice(0, 3),
        properties: c.properties,
        tags: c.tags,
        note_path: c.note_path,
        evidence_count: c.evidence.length,
        ...(firstEv
          ? {
              first_evidence: {
                document_id: firstEv.document_id,
                relative_path: runtimeFirstDoc?.document.relative_path ?? firstEv.relative_path,
                locator: firstEv.locator,
                source_exists: runtimeFirstDoc !== undefined,
              },
            }
          : {}),
        ...(isCenter !== undefined ? { is_center: isCenter } : {}),
      };
    };

    const toGraphEdge = (r: Relation): GraphEdge => ({
      id: r.id,
      source_id: r.source_id,
      target_id: r.target_id,
      relation_type: r.relation_type,
      relation_display_name: RELATION_TYPE_DISPLAY_NAMES[r.relation_type],
      rationale: r.rationale,
    });

    const matchingEdges: Relation[] = [];
    for (const rel of this.relationsById.values()) {
      if (options?.relation_type && rel.relation_type !== options.relation_type) {
        continue;
      }
      if (!validCertified.has(rel.source_id) || !validCertified.has(rel.target_id)) {
        continue;
      }
      matchingEdges.push(rel);
    }

    const centerId = options?.center_id?.trim() || null;
    if (centerId) {
      const centerConcept = validCertified.get(centerId);
      if (!centerConcept) {
        return { center_id: null, nodes: [], edges: [] };
      }

      const incidentEdges = matchingEdges.filter(
        (e) => e.source_id === centerId || e.target_id === centerId,
      );
      const neighborIds = new Set<string>([centerId]);
      for (const edge of incidentEdges) {
        neighborIds.add(edge.source_id);
        neighborIds.add(edge.target_id);
      }

      const nodes: GraphNode[] = [];
      for (const id of neighborIds) {
        const c = validCertified.get(id);
        if (c) {
          nodes.push(toGraphNode(c, id === centerId));
        }
      }
      nodes.sort((a, b) => {
        if (a.is_center) return -1;
        if (b.is_center) return 1;
        return a.name.localeCompare(b.name);
      });

      return {
        center_id: centerId,
        nodes,
        edges: incidentEdges.map(toGraphEdge),
      };
    }

    const nodes = [...validCertified.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((c) => toGraphNode(c));

    return {
      center_id: null,
      nodes,
      edges: matchingEdges.map(toGraphEdge),
    };
  }
}
