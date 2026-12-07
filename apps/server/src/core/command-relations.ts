import crypto from "node:crypto";
import {
  type AutoCleanedRelation,
  CheesesError,
  type CreateRelationRequest,
  type CreateRelationResponse,
  type DeleteRelationResponse,
  type Relation,
  type RelationsFile,
  SPEC_VERSION,
  acyclicRelationTypeKeys,
} from "@cheeses/shared";
import type { CommandKernel } from "./command.js";
import { loadRelationsFile } from "./loader-truth.js";
import { serializeYamlFile } from "./loader-yaml.js";
import { validateAcyclicRelation, validateRelationEndpoints } from "./validator-relations.js";
import { validateRelationRationale } from "./validator.js";

/**
 * Explicit relation write implementations (relations.yaml is the SSOT for all edges).
 * Each function runs UNLOCKED inside the Command serial queue.
 */

export async function createRelationImpl(
  kernel: CommandKernel,
  input: CreateRelationRequest,
): Promise<CreateRelationResponse> {
  const conceptsMap = kernel.getCurrentConcepts();
  const existingRelations = kernel.store.listRelations();

  validateRelationRationale(input.rationale);
  validateRelationEndpoints(
    input.source_id,
    input.target_id,
    input.relation_type,
    conceptsMap,
    existingRelations,
  );
  // VAL-02 泛化：对全部 acyclic:true（BROADER 恒强制）的关系类型判环
  validateAcyclicRelation(
    existingRelations,
    {
      source_id: input.source_id,
      target_id: input.target_id,
      relation_type: input.relation_type,
    },
    acyclicRelationTypeKeys(kernel.store.getOntology().relation_types),
  );

  const nextVersion = kernel.store.getMeta().currentOntologyVersion + 1;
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

  const loaded = loadRelationsFile(kernel.libraryRealDir);
  const currentRelations = loaded.exists ? loaded.file.relations : [];
  const updatedFile: RelationsFile = {
    spec_version: SPEC_VERSION,
    ontology_version: nextVersion,
    relations: [...currentRelations, relation],
  };

  await kernel.atomicWriteRel("ontology/relations.yaml", serializeYamlFile(updatedFile));
  await kernel.bumpAndPersistOntologyVersionUnlocked(nextVersion);

  kernel.store.setRuntimeRelation(relation);

  return {
    relation,
    ontology_version: nextVersion,
  };
}

export async function deleteRelationImpl(
  kernel: CommandKernel,
  id: string,
): Promise<DeleteRelationResponse> {
  const existing = kernel.store.getRelationById(id);
  if (!existing) {
    throw new CheesesError(404, "NOT_FOUND", "未找到对应的关系。");
  }

  const nextVersion = kernel.store.getMeta().currentOntologyVersion + 1;
  const loaded = loadRelationsFile(kernel.libraryRealDir);
  const remaining = loaded.file.relations.filter((r) => r.id !== id);
  const updatedFile: RelationsFile = {
    spec_version: SPEC_VERSION,
    ontology_version: nextVersion,
    relations: remaining,
  };

  await kernel.atomicWriteRel("ontology/relations.yaml", serializeYamlFile(updatedFile));
  await kernel.bumpAndPersistOntologyVersionUnlocked(nextVersion);

  kernel.store.removeRuntimeRelation(id);

  return {
    deleted: true,
    ontology_version: nextVersion,
  };
}

export async function cleanDanglingRelationsImpl(
  kernel: CommandKernel,
  danglingIds: readonly string[],
): Promise<AutoCleanedRelation[]> {
  if (danglingIds.length === 0) {
    return [];
  }
  const idSet = new Set(danglingIds);
  const loaded = loadRelationsFile(kernel.libraryRealDir);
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

  const nextVersion = kernel.store.getMeta().currentOntologyVersion + 1;
  const updatedFile: RelationsFile = {
    spec_version: SPEC_VERSION,
    ontology_version: nextVersion,
    relations: remaining,
  };

  await kernel.atomicWriteRel("ontology/relations.yaml", serializeYamlFile(updatedFile));
  await kernel.bumpAndPersistOntologyVersionUnlocked(nextVersion);

  for (const rel of removed) {
    kernel.store.removeRuntimeRelation(rel.id);
  }

  if (kernel.collab && kernel.auditChain) {
    const now = new Date().toISOString();
    const collab = kernel.collab;
    const auditChain = kernel.auditChain;
    const head = collab.db.transaction(() => {
      collab.recordSystemChangeCursor({
        family: "relation",
        entityId: "relations.yaml",
        updatedAt: now,
      });
      return auditChain.appendEntryInCurrentTx({
        actorUserId: "local-owner",
        actorRole: "owner",
        actionId: "relation.auto_clean",
        riskTier: "L1",
        targetRef: "ontology/relations.yaml",
        outcome: "ok",
        detailSummary: `扫描自动清理 ${removed.length} 条悬空关系`,
        createdAt: now,
      });
    })();
    auditChain.flushExternalAnchor(head.seq, head.entryHash);
  }

  return removed.map((r) => ({
    id: r.id,
    source_id: r.source_id,
    target_id: r.target_id,
    relation_type: r.relation_type,
    reason: "关联概念页已在磁盘删除，自动级联清理悬空关系",
  }));
}
