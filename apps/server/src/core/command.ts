import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  type AutoCleanedRelation,
  CheesesError,
  type Concept,
  type ConceptFrontmatter,
  type ConceptWriteResponse,
  type ConfirmConceptRequest,
  type CreateConceptRequest,
  type CreateRelationRequest,
  type CreateRelationResponse,
  DEFAULT_DOMAIN_ID,
  type DecisionEntry,
  type DeleteRelationResponse,
  type DocumentSyncStatus,
  type OntologyFile,
  type RebuildIndexResponse,
  type Relation,
  type RelationsFile,
  SPEC_VERSION,
  type SourceDocument,
  type SourceDocumentEntry,
  type UpdateConceptRequest,
  type WikilinkOccurrence,
} from "@cheeses/shared";
import writeFileAtomic from "write-file-atomic";
import { assertPathInSandbox, assertSourceFilePath } from "../boot/sandbox.js";
import {
  buildInitialConceptBody,
  patchConceptKeyPoints,
  splitMarkdownFrontmatter,
} from "./block-patcher.js";
import {
  createDefaultDecisionsFile,
  createDefaultOntologyFile,
  createDefaultRelationsFile,
  createDefaultSourcesFile,
  loadDecisionsFile,
  loadOntologyFile,
  loadRelationsFile,
  loadSourcesFile,
  parseConceptFile,
  serializeConceptMarkdown,
  serializeYamlFile,
  sha256Hex,
} from "./loader.js";
import type { ReadModelStore } from "./memory-store.js";
import { buildRejectionDecision } from "./normalize.js";
import {
  validateBroaderAcyclic,
  validateConceptKnowledgeGranularity,
  validateProperties,
  validateRelationEndpoints,
  validateRelationRationale,
  validateUniqueConceptNameInDomain,
} from "./validator.js";

/**
 * Generates a cross-platform safe filename inside `concepts/<slug>.md` with collision avoidance.
 */
export function generateSafeConceptNotePath(libraryRealDir: string, conceptName: string): string {
  const conceptsDir = assertPathInSandbox(libraryRealDir, "concepts");
  const existingLower = new Set<string>();
  if (fs.existsSync(conceptsDir)) {
    for (const entry of fs.readdirSync(conceptsDir)) {
      existingLower.add(entry.toLowerCase());
    }
  }

  // Strip cross-platform illegal filename chars (including ASCII control chars) and collapse whitespace
  let sanitized = "";
  for (const ch of conceptName.trim()) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || '<>:"/\\|?*'.includes(ch)) {
      sanitized += "-";
    } else {
      sanitized += ch;
    }
  }
  let base = sanitized
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "");

  if (!base) {
    base = "concept";
  }
  // Keep filename reasonably bounded
  if (base.length > 80) {
    base = base.slice(0, 80).replace(/-+$/, "");
  }

  let candidate = `${base}.md`;
  let suffix = 2;
  while (existingLower.has(candidate.toLowerCase())) {
    candidate = `${base}-${suffix}.md`;
    suffix++;
  }
  return `concepts/${candidate}`;
}

export interface SourceDocumentBatchUpsert {
  readonly entry: SourceDocumentEntry;
  readonly runtimeInfo: {
    readonly content_hash: string;
    readonly status: DocumentSyncStatus;
    readonly content_markdown?: string;
    readonly wikilinks?: WikilinkOccurrence[];
  };
}

export interface ExclusiveCommandContext {
  cleanDanglingRelations(danglingIds: readonly string[]): Promise<AutoCleanedRelation[]>;
  syncSourcesBatch(options: {
    readonly upserts: readonly SourceDocumentBatchUpsert[];
    readonly removeIds: readonly string[];
  }): Promise<{ readonly removedPaths: string[] }>;
}

/**
 * The ONLY authoritative write channel to the local truth files (Iron Rule 1):
 * - Serial queue lock preventing interleaved writes
 * - Path sandbox enforcement (Gate 1)
 * - Unified VAL-01~05 validation (Gate 2)
 * - Pre-write disk sha256 verification throwing 409 with { ours, theirs } (Gate 3)
 * - Single-file atomic replacement via `write-file-atomic` + immediate in-memory store refresh (Gate 4)
 * - Bumps `ontology_version` ONLY for the 4 official ontology knowledge mutations.
 */
export class CommandService {
  private readonly libraryRealDir: string;
  private readonly store: ReadModelStore;
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(libraryRealDir: string, store: ReadModelStore) {
    this.libraryRealDir = libraryRealDir;
    this.store = store;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(task, task);
    // Keep queue chain healthy even when a task throws
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * Executes a multi-step compound operation (such as full library scan) exclusively inside
   * the serial write queue, providing unlocked atomic batch primitives to prevent races and
   * avoid re-entrant deadlocks.
   */
  async runExclusive<T>(task: (ctx: ExclusiveCommandContext) => Promise<T>): Promise<T> {
    return this.enqueue(() =>
      task({
        cleanDanglingRelations: (danglingIds) => this.cleanDanglingRelationsUnlocked(danglingIds),
        syncSourcesBatch: (options) => this.syncSourcesBatchUnlocked(options),
      }),
    );
  }

  private async syncSourcesBatchUnlocked(options: {
    readonly upserts: readonly SourceDocumentBatchUpsert[];
    readonly removeIds: readonly string[];
  }): Promise<{ readonly removedPaths: string[] }> {
    const { upserts, removeIds } = options;
    for (const item of upserts) {
      assertSourceFilePath(this.libraryRealDir, item.entry.relative_path);
    }

    const loaded = loadSourcesFile(this.libraryRealDir);
    const removeIdSet = new Set(removeIds);
    const removedPaths: string[] = [];
    const currentDocs: SourceDocumentEntry[] = [];

    if (loaded.exists) {
      for (const doc of loaded.file.documents) {
        if (removeIdSet.has(doc.id)) {
          removedPaths.push(doc.relative_path);
        } else {
          currentDocs.push(doc);
        }
      }
    }

    for (const item of upserts) {
      const existingIdx = currentDocs.findIndex(
        (d) => d.id === item.entry.id || d.relative_path === item.entry.relative_path,
      );
      if (existingIdx >= 0) {
        currentDocs[existingIdx] = item.entry;
      } else {
        currentDocs.push(item.entry);
      }
    }

    if (upserts.length > 0 || removedPaths.length > 0) {
      await this.atomicWriteRel(
        "ontology/sources.yaml",
        serializeYamlFile({
          spec_version: SPEC_VERSION,
          documents: currentDocs,
        }),
      );
    }

    for (const id of removeIdSet) {
      this.store.removeRuntimeDocument(id);
    }

    for (const item of upserts) {
      const sourceDoc: SourceDocument = {
        ...item.entry,
        content_hash: item.runtimeInfo.content_hash,
        status: item.runtimeInfo.status,
      };
      this.store.setRuntimeDocument({
        document: sourceDoc,
        content_markdown: item.runtimeInfo.content_markdown,
        wikilinks: item.runtimeInfo.wikilinks ?? [],
      });
    }

    return { removedPaths };
  }

  private async atomicWriteRel(relPath: string, content: string): Promise<string> {
    const absPath = assertPathInSandbox(this.libraryRealDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    await writeFileAtomic(absPath, content, { encoding: "utf8" });
    return sha256Hex(content);
  }

  private getCurrentConcepts(): Map<string, Concept> {
    const map = new Map<string, Concept>();
    for (const [id, rec] of this.store.conceptsById) {
      map.set(id, rec.concept);
    }
    return map;
  }

  private async bumpAndPersistOntologyVersionUnlocked(nextVersion: number): Promise<void> {
    const loaded = loadOntologyFile(this.libraryRealDir);
    const ontologyFile: OntologyFile = loaded.exists ? loaded.file : createDefaultOntologyFile();

    const updated: OntologyFile = {
      ...ontologyFile,
      ontology_version: nextVersion,
    };
    await this.atomicWriteRel("ontology/ontology.yaml", serializeYamlFile(updated));
    this.store.setOntology(updated);
    this.store.setOntologyVersion(nextVersion);
  }

  /**
   * Rebuilds the in-memory read model from disk inside the serial queue,
   * automatically cascade-cleaning any dangling relations via the atomic Command path.
   */
  async rebuildIndex(): Promise<RebuildIndexResponse> {
    return this.enqueue(async () => {
      const result = await this.store.rebuildFromDisk({
        cleanDanglingRelations: (danglingIds) => this.cleanDanglingRelationsUnlocked(danglingIds),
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
  async createConcept(input: CreateConceptRequest): Promise<ConceptWriteResponse> {
    return this.enqueue(async () => {
      const domainIds = input.domain_ids?.length ? input.domain_ids : [DEFAULT_DOMAIN_ID];
      const existingConcepts = this.getCurrentConcepts();

      validateUniqueConceptNameInDomain(input.name, domainIds, existingConcepts.values());
      validateConceptKnowledgeGranularity({
        summary: input.summary,
        key_points: input.key_points,
        requireEvidence: false,
      });
      validateProperties(input.properties ?? {});

      const nextVersion = this.store.getMeta().currentOntologyVersion + 1;
      const id = crypto.randomUUID();
      const notePath = generateSafeConceptNotePath(this.libraryRealDir, input.name);

      const frontmatter: ConceptFrontmatter = {
        spec_version: SPEC_VERSION,
        id,
        domain_ids: domainIds,
        name: input.name.trim(),
        aliases: (input.aliases ?? []).map((a) => a.trim()).filter(Boolean),
        summary: input.summary.trim(),
        tags: (input.tags ?? []).map((t) => t.trim()).filter(Boolean),
        certification: "certified",
        ontology_version: nextVersion,
        properties: input.properties ?? {},
        evidence: input.evidence ?? [],
        lifecycle: "active",
      };

      const body = buildInitialConceptBody(frontmatter.name, input.key_points);
      const fullMarkdown = serializeConceptMarkdown(frontmatter, body);

      // Single-file atomic write of concept page first, then ontology.yaml version update
      const fileSha256 = await this.atomicWriteRel(notePath, fullMarkdown);
      await this.bumpAndPersistOntologyVersionUnlocked(nextVersion);

      const parsed = parseConceptFile(fullMarkdown, notePath);
      this.store.setRuntimeConcept(parsed);

      return {
        concept: parsed.concept,
        file_sha256: fileSha256,
        ontology_version: nextVersion,
      };
    });
  }

  /**
   * One-way confirmation `pending -> certified` (`确认并落盘`).
   * Embeds discovered `evidence[]` into `concepts/<slug>.md`, removes pending entry,
   * and bumps `ontology_version + 1`.
   */
  async confirmConcept(input: ConfirmConceptRequest): Promise<ConceptWriteResponse> {
    return this.enqueue(async () => {
      const pending = this.store.getPendingConcept(input.pending_key);
      if (!pending) {
        throw new CheesesError(404, "NOT_FOUND", `未找到待确认概念候选 "${input.pending_key}"。`, {
          details: [{ field: "pending_key", message: "待确认项不存在或已处理" }],
          remediation: "请先刷新页面或重新扫描目录。",
        });
      }

      const domainIds = input.domain_ids?.length ? input.domain_ids : [DEFAULT_DOMAIN_ID];
      const existingConcepts = this.getCurrentConcepts();

      validateUniqueConceptNameInDomain(input.name, domainIds, existingConcepts.values());
      validateConceptKnowledgeGranularity({
        summary: input.summary,
        key_points: input.key_points,
        requireEvidence: true,
        evidence: pending.evidence,
      });
      validateProperties(input.properties ?? {});

      const nextVersion = this.store.getMeta().currentOntologyVersion + 1;
      const id = crypto.randomUUID();
      const notePath = generateSafeConceptNotePath(this.libraryRealDir, input.name);

      const frontmatter: ConceptFrontmatter = {
        spec_version: SPEC_VERSION,
        id,
        domain_ids: domainIds,
        name: input.name.trim(),
        aliases: (input.aliases ?? []).map((a) => a.trim()).filter(Boolean),
        summary: input.summary.trim(),
        tags: (input.tags ?? []).map((t) => t.trim()).filter(Boolean),
        certification: "certified",
        ontology_version: nextVersion,
        properties: input.properties ?? {},
        evidence: pending.evidence,
        lifecycle: "active",
      };

      const body = buildInitialConceptBody(frontmatter.name, input.key_points);
      const fullMarkdown = serializeConceptMarkdown(frontmatter, body);

      const fileSha256 = await this.atomicWriteRel(notePath, fullMarkdown);
      await this.bumpAndPersistOntologyVersionUnlocked(nextVersion);

      const parsed = parseConceptFile(fullMarkdown, notePath);
      this.store.setRuntimeConcept(parsed);
      this.store.removePendingConcept(input.pending_key);

      return {
        concept: parsed.concept,
        file_sha256: fileSha256,
        ontology_version: nextVersion,
      };
    });
  }

  /**
   * Saves edits to an existing `certified` concept (`PATCH /api/concepts/:id`).
   * - Gate 1: Sandbox check
   * - Gate 2: VAL-01, VAL-03, VAL-05 validation
   * - Gate 3: Pre-write `expected_file_sha256` verification -> 409 CONFLICT_DISK_MODIFIED with { ours, theirs }
   * - Gate 4: Block-level `## 要点` patching (preserving ALL free body bytes) + atomic write + `ontology_version + 1`
   */
  async updateConcept(id: string, input: UpdateConceptRequest): Promise<ConceptWriteResponse> {
    return this.enqueue(async () => {
      const runtime = this.store.getConceptById(id);
      if (!runtime) {
        throw new CheesesError(404, "NOT_FOUND", `未找到概念 "${id}"。`);
      }
      if (runtime.concept.format_status === "invalid") {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          "该概念页当前处于格式异常状态，只读禁止覆盖，请先在 Obsidian 修复 YAML 语法后重扫。",
          {
            details: runtime.format_error ? [runtime.format_error] : undefined,
          },
        );
      }

      const absPath = assertPathInSandbox(this.libraryRealDir, runtime.concept.note_path);
      if (!fs.existsSync(absPath)) {
        throw new CheesesError(
          404,
          "NOT_FOUND",
          `概念页文件 ${runtime.concept.note_path} 已在磁盘上被删除。`,
          {
            remediation: "请点击「扫描目录」或「重建索引」同步磁盘变更。",
          },
        );
      }

      // Read current disk bytes & verify sha256 BEFORE any modification (Gate 3)
      const diskRaw = fs.readFileSync(absPath, "utf8");
      const actualSha256 = sha256Hex(diskRaw);

      // Prepare proposed patched markdown for conflict comparison (ours) or atomic write
      const existingConcepts = this.getCurrentConcepts();
      validateUniqueConceptNameInDomain(
        input.name,
        runtime.concept.domain_ids,
        existingConcepts.values(),
        id,
      );
      validateConceptKnowledgeGranularity({
        summary: input.summary,
        key_points: input.key_points,
        requireEvidence: false,
      });
      const nextProperties = input.properties ?? runtime.concept.properties;
      validateProperties(nextProperties, runtime.concept.note_path);

      const nextEvidence = [...runtime.concept.evidence];
      if (input.append_evidence) {
        const candidate = input.append_evidence;
        const alreadyExists = nextEvidence.some(
          (ev) =>
            ev.document_id === candidate.document_id &&
            ev.locator === candidate.locator &&
            ev.excerpt === candidate.excerpt,
        );
        if (!alreadyExists) {
          nextEvidence.push(candidate);
        }
      }

      const nextVersion = this.store.getMeta().currentOntologyVersion + 1;
      const nextFrontmatter: ConceptFrontmatter = {
        spec_version: SPEC_VERSION,
        id: runtime.concept.id,
        domain_ids: runtime.concept.domain_ids,
        name: input.name.trim(),
        aliases:
          input.aliases !== undefined
            ? input.aliases.map((a) => a.trim()).filter(Boolean)
            : runtime.concept.aliases,
        summary: input.summary.trim(),
        tags:
          input.tags !== undefined
            ? input.tags.map((t) => t.trim()).filter(Boolean)
            : runtime.concept.tags,
        certification: "certified",
        ontology_version: nextVersion,
        properties: nextProperties,
        evidence: nextEvidence,
        lifecycle: runtime.concept.lifecycle,
      };

      const split = splitMarkdownFrontmatter(diskRaw);
      const patchedBody = patchConceptKeyPoints(
        split.bodyRaw,
        input.key_points,
        nextFrontmatter.name,
      );
      const proposedMarkdown = serializeConceptMarkdown(nextFrontmatter, patchedBody);

      if (actualSha256 !== input.expected_file_sha256) {
        throw new CheesesError(
          409,
          "CONFLICT_DISK_MODIFIED",
          "概念页在磁盘上已被外部修改，已拦截保存以防覆盖手改内容。",
          {
            details: [
              {
                file: runtime.concept.note_path,
                expected_sha256: input.expected_file_sha256,
                actual_sha256: actualSha256,
                ours: proposedMarkdown,
                theirs: diskRaw,
              },
            ],
            remediation: "请重新加载磁盘最新版本后重试。",
          },
        );
      }

      const newSha256 = await this.atomicWriteRel(runtime.concept.note_path, proposedMarkdown);
      await this.bumpAndPersistOntologyVersionUnlocked(nextVersion);

      const reparsed = parseConceptFile(proposedMarkdown, runtime.concept.note_path);
      this.store.setRuntimeConcept(reparsed);

      return {
        concept: reparsed.concept,
        file_sha256: newSha256,
        ontology_version: nextVersion,
      };
    });
  }

  /**
   * Rejects a `pending` concept candidate and atomically appends permanent rejection
   * fingerprints to `ontology/decisions.yaml`.
   * Does NOT bump `ontology_version`.
   */
  async rejectPendingConcept(
    pendingKey: string,
  ): Promise<{ rejected: true; entries: DecisionEntry[] }> {
    return this.enqueue(async () => {
      const pending = this.store.getPendingConcept(pendingKey);
      if (!pending) {
        throw new CheesesError(404, "NOT_FOUND", `未找到待确认概念候选 "${pendingKey}"。`);
      }

      const loaded = loadDecisionsFile(this.libraryRealDir);
      const file = loaded.exists ? loaded.file : createDefaultDecisionsFile();
      const existing = [...file.decisions];
      const added: DecisionEntry[] = [];
      const now = new Date().toISOString();

      const seenDocHashes = new Set<string>();
      for (const ev of pending.evidence) {
        const dedupeKey = `${ev.document_id}::${ev.content_hash}`;
        if (seenDocHashes.has(dedupeKey)) {
          continue;
        }
        seenDocHashes.add(dedupeKey);

        const entry = buildRejectionDecision(pending.name, ev.document_id, ev.content_hash, now);
        const alreadyExists = existing.some(
          (e) =>
            e.kind === entry.kind &&
            e.fingerprint === entry.fingerprint &&
            e.document_id === entry.document_id &&
            e.document_hash === entry.document_hash,
        );
        if (!alreadyExists) {
          existing.push(entry);
          added.push(entry);
        }
      }

      const updatedFile = {
        spec_version: SPEC_VERSION,
        decisions: existing,
      };
      await this.atomicWriteRel("ontology/decisions.yaml", serializeYamlFile(updatedFile));
      this.store.setDecisions(existing);
      this.store.removePendingConcept(pendingKey);

      return { rejected: true, entries: added };
    });
  }

  /**
   * Creates an explicit `certified` relation between two existing `certified` concepts.
   * Enforces VAL-02 (`BROADER` DAG acyclic), VAL-03 (`rationale` required), VAL-04 (valid endpoints).
   * Bumps `ontology_version + 1`.
   */
  async createRelation(input: CreateRelationRequest): Promise<CreateRelationResponse> {
    return this.enqueue(async () => {
      const conceptsMap = this.getCurrentConcepts();
      const existingRelations = this.store.listRelations();

      validateRelationRationale(input.rationale);
      validateRelationEndpoints(
        input.source_id,
        input.target_id,
        input.relation_type,
        conceptsMap,
        existingRelations,
      );
      validateBroaderAcyclic(existingRelations, {
        source_id: input.source_id,
        target_id: input.target_id,
        relation_type: input.relation_type,
      });

      const nextVersion = this.store.getMeta().currentOntologyVersion + 1;
      const relation: Relation = {
        id: crypto.randomUUID(),
        source_id: input.source_id,
        target_id: input.target_id,
        relation_type: input.relation_type,
        rationale: input.rationale.trim(),
        assertion_origin: "explicit_human",
        certification: "certified",
        evidence: input.evidence ?? [],
        lifecycle: "active",
        ontology_version: nextVersion,
        created_at: new Date().toISOString(),
      };

      const loaded = loadRelationsFile(this.libraryRealDir);
      const currentRelations = loaded.exists ? loaded.file.relations : [];
      const updatedFile: RelationsFile = {
        spec_version: SPEC_VERSION,
        ontology_version: nextVersion,
        relations: [...currentRelations, relation],
      };

      await this.atomicWriteRel("ontology/relations.yaml", serializeYamlFile(updatedFile));
      await this.bumpAndPersistOntologyVersionUnlocked(nextVersion);

      this.store.setRuntimeRelation(relation);

      return {
        relation,
        ontology_version: nextVersion,
      };
    });
  }

  /**
   * Deletes an explicit relation from `ontology/relations.yaml` and bumps `ontology_version + 1`.
   */
  async deleteRelation(id: string): Promise<DeleteRelationResponse> {
    return this.enqueue(async () => {
      const existing = this.store.getRelationById(id);
      if (!existing) {
        throw new CheesesError(404, "NOT_FOUND", `未找到关系 "${id}"。`);
      }

      const nextVersion = this.store.getMeta().currentOntologyVersion + 1;
      const loaded = loadRelationsFile(this.libraryRealDir);
      const remaining = loaded.file.relations.filter((r) => r.id !== id);
      const updatedFile: RelationsFile = {
        spec_version: SPEC_VERSION,
        ontology_version: nextVersion,
        relations: remaining,
      };

      await this.atomicWriteRel("ontology/relations.yaml", serializeYamlFile(updatedFile));
      await this.bumpAndPersistOntologyVersionUnlocked(nextVersion);

      this.store.removeRuntimeRelation(id);

      return {
        deleted: true,
        ontology_version: nextVersion,
      };
    });
  }

  /**
   * Public locked entry to cascade-clean dangling relations from `ontology/relations.yaml`.
   */
  async cleanDanglingRelations(danglingIds: readonly string[]): Promise<AutoCleanedRelation[]> {
    return this.enqueue(() => this.cleanDanglingRelationsUnlocked(danglingIds));
  }

  private async cleanDanglingRelationsUnlocked(
    danglingIds: readonly string[],
  ): Promise<AutoCleanedRelation[]> {
    if (danglingIds.length === 0) {
      return [];
    }
    const idSet = new Set(danglingIds);
    const loaded = loadRelationsFile(this.libraryRealDir);
    const removed: Relation[] = [];
    const remaining: Relation[] = [];

    for (const rel of loaded.file.relations) {
      if (idSet.has(rel.id)) {
        removed.push(rel);
      } else {
        remaining.push(rel);
      }
    }

    if (removed.length === 0) {
      return [];
    }

    const nextVersion = this.store.getMeta().currentOntologyVersion + 1;
    const updatedFile: RelationsFile = {
      spec_version: SPEC_VERSION,
      ontology_version: nextVersion,
      relations: remaining,
    };

    await this.atomicWriteRel("ontology/relations.yaml", serializeYamlFile(updatedFile));
    await this.bumpAndPersistOntologyVersionUnlocked(nextVersion);

    for (const rel of removed) {
      this.store.removeRuntimeRelation(rel.id);
    }

    return removed.map((r) => ({
      id: r.id,
      source_id: r.source_id,
      target_id: r.target_id,
      relation_type: r.relation_type,
      reason: "关联概念页已在磁盘删除，自动级联清理悬空关系",
    }));
  }

  /**
   * Registers or updates an active source document entry in `ontology/sources.yaml`.
   * Does NOT bump `ontology_version`.
   */
  async upsertSourceDocument(
    entry: SourceDocumentEntry,
    runtimeInfo: {
      readonly content_hash: string;
      readonly status: DocumentSyncStatus;
      readonly content_markdown?: string;
      readonly wikilinks?: WikilinkOccurrence[];
    },
  ): Promise<SourceDocument> {
    return this.enqueue(async () => {
      assertSourceFilePath(this.libraryRealDir, entry.relative_path);

      const loaded = loadSourcesFile(this.libraryRealDir);
      const currentDocs = loaded.exists ? [...loaded.file.documents] : [];
      const existingIdx = currentDocs.findIndex(
        (d) => d.id === entry.id || d.relative_path === entry.relative_path,
      );

      if (existingIdx >= 0) {
        currentDocs[existingIdx] = entry;
      } else {
        currentDocs.push(entry);
      }

      const updatedFile = {
        spec_version: SPEC_VERSION,
        documents: currentDocs,
      };
      await this.atomicWriteRel("ontology/sources.yaml", serializeYamlFile(updatedFile));

      const sourceDoc: SourceDocument = {
        ...entry,
        content_hash: runtimeInfo.content_hash,
        status: runtimeInfo.status,
      };
      this.store.setRuntimeDocument({
        document: sourceDoc,
        content_markdown: runtimeInfo.content_markdown,
        wikilinks: runtimeInfo.wikilinks ?? [],
      });
      return sourceDoc;
    });
  }

  /**
   * Updates `acknowledged_hash` to current disk sha256 (`drifted -> synced`).
   * Does NOT bump `ontology_version`.
   */
  async acknowledgeSourceDocument(id: string, currentDiskHash: string): Promise<SourceDocument> {
    return this.enqueue(async () => {
      const runtimeDoc = this.store.getDocumentById(id);
      if (!runtimeDoc) {
        throw new CheesesError(404, "NOT_FOUND", `未找到原始文档 "${id}"。`);
      }

      const now = new Date().toISOString();
      const loaded = loadSourcesFile(this.libraryRealDir);
      const docs = loaded.exists ? [...loaded.file.documents] : [];
      const idx = docs.findIndex((d) => d.id === id);
      if (idx === -1) {
        throw new CheesesError(404, "NOT_FOUND", `sources.yaml 中未找到原始文档 "${id}"。`);
      }

      const updatedEntry: SourceDocumentEntry = {
        ...docs[idx]!,
        acknowledged_hash: currentDiskHash,
        acknowledged_at: now,
        last_scanned_at: now,
      };
      docs[idx] = updatedEntry;

      await this.atomicWriteRel(
        "ontology/sources.yaml",
        serializeYamlFile({
          spec_version: SPEC_VERSION,
          documents: docs,
        }),
      );

      const updatedSourceDoc: SourceDocument = {
        ...updatedEntry,
        content_hash: currentDiskHash,
        status: "synced",
      };
      this.store.setRuntimeDocument({
        document: updatedSourceDoc,
        content_markdown: runtimeDoc.content_markdown,
        wikilinks: runtimeDoc.wikilinks,
      });

      return updatedSourceDoc;
    });
  }

  /**
   * Automatically evicts missing source documents from `ontology/sources.yaml`
   * without touching any existing concepts. Does NOT bump `ontology_version`.
   */
  async removeMissingSourceDocuments(missingIds: readonly string[]): Promise<string[]> {
    return this.enqueue(async () => {
      if (missingIds.length === 0) {
        return [];
      }
      const idSet = new Set(missingIds);
      const loaded = loadSourcesFile(this.libraryRealDir);
      if (!loaded.exists) {
        return [];
      }

      const removedPaths: string[] = [];
      const remaining: SourceDocumentEntry[] = [];

      for (const doc of loaded.file.documents) {
        if (idSet.has(doc.id)) {
          removedPaths.push(doc.relative_path);
        } else {
          remaining.push(doc);
        }
      }

      if (removedPaths.length === 0) {
        return [];
      }

      await this.atomicWriteRel(
        "ontology/sources.yaml",
        serializeYamlFile({
          spec_version: SPEC_VERSION,
          documents: remaining,
        }),
      );

      for (const id of idSet) {
        this.store.removeRuntimeDocument(id);
      }

      return removedPaths;
    });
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
      const def = createDefaultOntologyFile();
      await this.atomicWriteRel("ontology/ontology.yaml", serializeYamlFile(def));
      this.store.setOntology(def);
      return def;
    });
  }
}

// Re-export createDefaultSourcesFile/createDefaultRelationsFile helpers for convenience
export { createDefaultRelationsFile, createDefaultSourcesFile };
