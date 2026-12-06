import fs from "node:fs";
import {
  CheesesError,
  type ClusterAcceptRequest,
  type ClusterAcceptResponse,
  type Concept,
  type ConceptFrontmatter,
  type DecisionEntry,
  type PendingConcept,
  type PendingRelationConfirmRequest,
  type PendingRelationConfirmResponse,
  SPEC_VERSION,
  acyclicRelationTypeKeys,
} from "@cheeses/shared";
import { assertPathInSandbox } from "../boot/sandbox.js";
import { splitMarkdownFrontmatter } from "./block-patcher.js";
import { cascadeConfirmRelationEndpointsImpl } from "./command-pending.js";
import type { CommandKernel } from "./command.js";
import { parseConceptFile, serializeConceptMarkdown } from "./loader-concepts.js";
import { loadDecisionsFile, loadRelationsFile, sha256Hex } from "./loader-truth.js";
import { serializeYamlFile } from "./loader-yaml.js";
import { buildRelationRejectionDecision } from "./normalize.js";
import type { ReadModelStore } from "./read-model.js";
import { validateAcyclicRelation, validateRelationEndpoints } from "./validator-relations.js";
import { validateRelationRationale } from "./validator.js";

/**
 * M9 提案落盘实现（同义归并采纳 / 候选关系确认与驳回；ADR-052 / VAL-02 / VAL-04 /
 * VAL-08；在 Command 串行队列内解锁执行）：
 * - `attach_certified`：向既有已确认概念追加别名与出处（单文件原子写 + CAS 409 +
 *   `ontology_version +1`），随后清理成员候选与全部涉及归并组（仅派生层）；
 * - `confirm`：双端必须均已确认（VAL-04）+ 全 `acyclic=true` 类型判环（VAL-02）后落盘
 *   `relations.yaml`（`assertion_origin: ai_confirmed`）；
 * - `reject`：写关系永久驳回指纹 `relation:<src>|<type>|<tgt>` 至 `decisions.yaml`
 *   （永不复活，不递增版本）。
 */

export async function acceptClusterImpl(
  kernel: CommandKernel,
  clusterId: string,
  input: ClusterAcceptRequest,
): Promise<ClusterAcceptResponse> {
  const cluster = kernel.store.listSynonymClusters().find((c) => c.cluster_id === clusterId);
  if (!cluster) {
    throw new CheesesError(404, "NOT_FOUND", "未找到对应的同义词归并建议，请刷新后重试。");
  }
  if (input.mode !== cluster.target_mode) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "采纳方式与归并建议登记的目标形态不一致，请刷新后重试。",
      {
        details: [
          { field: "mode", message: `建议形态为 ${cluster.target_mode}，收到 ${input.mode}` },
        ],
      },
    );
  }

  const memberRows = cluster.member_pending_keys
    .map((key) => kernel.store.getPendingConcept(key))
    .filter((row): row is NonNullable<typeof row> => row !== undefined);
  if (memberRows.length === 0) {
    // 成员已被处理：按幂等语义清理空壳归并组后返回 404 提示刷新
    kernel.store.deleteSynonymCluster(clusterId);
    throw new CheesesError(
      404,
      "NOT_FOUND",
      "归并组成员已不存在（可能已被确认或忽略），请刷新后重试。",
    );
  }

  if (input.mode === "merge_pending") {
    return acceptClusterMergePending(
      kernel,
      cluster.primary_key,
      input.primary_key,
      memberRows,
      clusterId,
    );
  }
  return acceptClusterAttachCertified(kernel, cluster.primary_key, memberRows, clusterId, input);
}

/** `merge_pending`：次词并入主词 `aliases + evidence[]`（仅派生层，绝不触真身）。 */
function acceptClusterMergePending(
  kernel: CommandKernel,
  registeredPrimaryKey: string,
  requestedPrimaryKey: string | undefined,
  memberRows: readonly PendingRow[],
  clusterId: string,
): ClusterAcceptResponse {
  const primaryKey = requestedPrimaryKey ?? registeredPrimaryKey;
  const primary = kernel.store.getPendingConcept(primaryKey);
  if (!primary) {
    throw new CheesesError(404, "NOT_FOUND", "归并组主词候选已不存在，请刷新后重试。");
  }
  const members = memberRows.filter((row) => row.pending_key !== primaryKey);
  if (members.length === 0) {
    kernel.store.deleteSynonymCluster(clusterId);
    throw new CheesesError(404, "NOT_FOUND", "归并组次词已不存在，请刷新后重试。");
  }

  // 次词并入主词别名：pending 行无独立别名列，暂存 `draft_aliases`（确认落盘时转为概念 aliases）
  const existingAliasSet = new Set(
    [primary.name, ...(primary.draft_aliases ?? [])].map((name) => name.trim().toLowerCase()),
  );
  const mergedDraftAliases = [...(primary.draft_aliases ?? [])];
  const mergedEvidence = [...primary.evidence];
  for (const member of members) {
    if (!existingAliasSet.has(member.name.trim().toLowerCase())) {
      mergedDraftAliases.push(member.name);
      existingAliasSet.add(member.name.trim().toLowerCase());
    }
    for (const ev of member.evidence) {
      const duplicate = mergedEvidence.some(
        (existing) =>
          existing.document_id === ev.document_id &&
          existing.locator === ev.locator &&
          existing.excerpt === ev.excerpt,
      );
      if (!duplicate) {
        mergedEvidence.push(ev);
      }
    }
  }

  const mergedKeyPoints =
    primary.draft_key_points && primary.draft_key_points.length > 0
      ? primary.draft_key_points
      : (members.find((member) => (member.draft_key_points?.length ?? 0) > 0)?.draft_key_points ??
        []);
  const merged = {
    // 全字段显式回填（满足 z.output 形态：ClusterAcceptResponse.merged_pending 直出）
    pending_key: primary.pending_key,
    origin: primary.origin ?? "wikilink",
    run_id: primary.run_id ?? "",
    name: primary.name,
    certification: "pending" as const,
    draft_summary:
      primary.draft_summary ||
      members.map((member) => member.draft_summary ?? "").find((summary) => summary.length > 0) ||
      "",
    draft_key_points: mergedKeyPoints,
    draft_aliases: mergedDraftAliases,
    draft_properties: primary.draft_properties ?? {},
    suggested_domain_id: primary.suggested_domain_id ?? "",
    evidence: mergedEvidence,
  };
  // 级联清理成员候选（连带清空涉及归并组与悬空候选关系）→ 回写合并后的主词 → 删除本集群。
  // P2：SqliteFtsReadModelStore 提供单事务原语 applyClusterMergePending（三步原子化，
  // 任一步失败整体回滚）；未跟进该原语的备用 store 实现回落既有三步路径（终态一致）。
  const memberKeys = members.map((member) => member.pending_key);
  if (supportsAtomicClusterMerge(kernel.store)) {
    kernel.store.applyClusterMergePending(merged, memberKeys, clusterId);
  } else {
    kernel.store.removePendingsWithCascade(memberKeys);
    kernel.store.upsertPendingConcept(merged);
    kernel.store.deleteSynonymCluster(clusterId);
  }
  return { merged_pending: merged };
}

/** `attach_certified`：向既有已确认概念追加别名与出处（真身单文件原子写 + CAS 409）。 */
async function acceptClusterAttachCertified(
  kernel: CommandKernel,
  registeredPrimaryKey: string,
  memberRows: readonly PendingRow[],
  clusterId: string,
  input: ClusterAcceptRequest,
): Promise<ClusterAcceptResponse> {
  const conceptId = input.primary_key ?? registeredPrimaryKey;
  if (!input.expected_file_sha256) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "并入已有概念必须携带 expected_file_sha256（防并发覆盖），请刷新概念详情后重试。",
      { details: [{ field: "expected_file_sha256", message: "缺少概念页磁盘指纹" }] },
    );
  }
  const runtime = kernel.store.getConceptById(conceptId);
  if (
    !runtime ||
    runtime.concept.certification !== "certified" ||
    runtime.concept.format_status !== "valid" ||
    runtime.concept.lifecycle !== "active"
  ) {
    throw new CheesesError(404, "NOT_FOUND", "未找到目标已确认概念，请刷新后重试。");
  }
  const absPath = assertPathInSandbox(kernel.libraryRealDir, runtime.concept.note_path);
  if (!fs.existsSync(absPath)) {
    throw new CheesesError(404, "NOT_FOUND", "概念页文件已在磁盘上被删除。");
  }
  const diskRaw = fs.readFileSync(absPath, "utf8");
  const actualSha256 = sha256Hex(diskRaw);
  if (actualSha256 !== input.expected_file_sha256) {
    throw new CheesesError(
      409,
      "CONFLICT_DISK_MODIFIED",
      "概念页在磁盘上已被外部修改，已拦截并入操作以防覆盖手改内容。",
      {
        details: [{ file: runtime.concept.note_path }],
        remediation: "请重新加载磁盘最新版本后重试。",
      },
    );
  }

  const memberNames = memberRows.map((row) => row.name);
  const existingLower = new Set(
    [runtime.concept.name, ...runtime.concept.aliases].map((name) => name.trim().toLowerCase()),
  );
  const appendAliases = memberNames.filter((name) => !existingLower.has(name.trim().toLowerCase()));
  const appendEvidence = memberRows
    .flatMap((row) => row.evidence)
    .filter(
      (ev) =>
        !runtime.concept.evidence.some(
          (existing) =>
            existing.document_id === ev.document_id &&
            existing.locator === ev.locator &&
            existing.excerpt === ev.excerpt,
        ),
    );

  const nextVersion = kernel.store.getMeta().currentOntologyVersion + 1;
  const nextFrontmatter: ConceptFrontmatter = {
    spec_version: SPEC_VERSION,
    id: runtime.concept.id,
    domain_ids: runtime.concept.domain_ids,
    name: runtime.concept.name,
    aliases: [...runtime.concept.aliases, ...appendAliases],
    summary: runtime.concept.summary,
    tags: runtime.concept.tags,
    certification: runtime.concept.certification,
    ontology_version: nextVersion,
    properties: runtime.concept.properties,
    evidence: [...runtime.concept.evidence, ...appendEvidence],
    lifecycle: runtime.concept.lifecycle,
  };
  const split = splitMarkdownFrontmatter(diskRaw);
  const proposedMarkdown = serializeConceptMarkdown(nextFrontmatter, split.bodyRaw);

  const newSha256 = await kernel.atomicWriteRel(runtime.concept.note_path, proposedMarkdown);
  await kernel.bumpAndPersistOntologyVersionUnlocked(nextVersion);
  const reparsed = parseConceptFile(proposedMarkdown, runtime.concept.note_path);
  kernel.store.setRuntimeConcept(reparsed);

  // 追加语义仅「并入别名与出处」：清成员候选与全部涉及归并组（绝不建重复页）
  kernel.store.removePendingsWithCascade(memberRows.map((row) => row.pending_key));
  kernel.store.deleteSynonymCluster(clusterId);

  return {
    concept: reparsed.concept,
    file_sha256: newSha256,
    ontology_version: nextVersion,
  };
}

export async function confirmPendingRelationImpl(
  kernel: CommandKernel,
  pendingRelId: string,
  input: PendingRelationConfirmRequest,
): Promise<PendingRelationConfirmResponse> {
  const pendingRel = kernel.store.getPendingRelation(pendingRelId);
  if (!pendingRel) {
    throw new CheesesError(404, "NOT_FOUND", "未找到对应的候选关系，请刷新后重试。");
  }
  const relationType = input.relation_type ?? pendingRel.relation_type;
  const rationale = input.rationale ?? pendingRel.rationale;
  const hasPendingEndpoint =
    pendingRel.source_ref_kind === "pending" || pendingRel.target_ref_kind === "pending";

  // VAL-04：未开启联动确认时，双端必须均已确认为 active + certified 概念
  const resolveEndpoint = (kind: string, ref: string, name: string): string => {
    if (kind === "concept") return ref;
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `候选关系端点「${name}」尚未确认落盘，请先在待确认列表确认该概念后再确认关系。`,
      {
        details: [
          { rule: "VAL-04", field: "target_name", message: `端点 "${name}" 仍是待确认候选` },
        ],
      },
    );
  };
  let sourceId: string;
  let targetId: string;
  let confirmedConcepts: Concept[] = [];
  if (hasPendingEndpoint && input.cascade_confirm_endpoints === true) {
    const cascaded = await cascadeConfirmRelationEndpointsImpl(
      kernel,
      pendingRel,
      relationType,
      rationale,
    );
    sourceId = cascaded.sourceId;
    targetId = cascaded.targetId;
    confirmedConcepts = cascaded.confirmedConcepts;
  } else {
    sourceId = resolveEndpoint(
      pendingRel.source_ref_kind,
      pendingRel.source_ref,
      pendingRel.source_name,
    );
    targetId = resolveEndpoint(
      pendingRel.target_ref_kind,
      pendingRel.target_ref,
      pendingRel.target_name,
    );
  }

  const conceptsMap = kernel.getCurrentConcepts();
  const existingRelations = kernel.store.listRelations();
  validateRelationRationale(rationale);
  validateRelationEndpoints(sourceId, targetId, relationType, conceptsMap, existingRelations);
  validateAcyclicRelation(
    existingRelations,
    { source_id: sourceId, target_id: targetId, relation_type: relationType },
    acyclicRelationTypeKeys(kernel.store.getOntology().relation_types),
  );

  const nextVersion = kernel.store.getMeta().currentOntologyVersion + 1;
  const relation = {
    id: crypto.randomUUID(),
    source_id: sourceId,
    target_id: targetId,
    relation_type: relationType,
    rationale: rationale.trim(),
    assertion_origin: "ai_confirmed" as const,
    certification: "certified" as const,
    evidence: pendingRel.evidence,
    lifecycle: "active" as const,
    ontology_version: nextVersion,
    created_at: new Date().toISOString(),
  };
  const loaded = loadRelationsFile(kernel.libraryRealDir);
  const updatedFile = {
    spec_version: SPEC_VERSION,
    ontology_version: nextVersion,
    relations: [...(loaded.exists ? loaded.file.relations : []), relation],
  };
  await kernel.atomicWriteRel("ontology/relations.yaml", serializeYamlFile(updatedFile));
  await kernel.bumpAndPersistOntologyVersionUnlocked(nextVersion);

  kernel.store.setRuntimeRelation(relation);
  kernel.store.deletePendingRelation(pendingRelId);
  return {
    relation: relation as PendingRelationConfirmResponse["relation"],
    ...(confirmedConcepts.length > 0 ? { confirmed_concepts: confirmedConcepts } : {}),
    ontology_version: nextVersion,
  };
}

export async function rejectPendingRelationImpl(
  kernel: CommandKernel,
  pendingRelId: string,
): Promise<{ rejected: true }> {
  const pendingRel = kernel.store.getPendingRelation(pendingRelId);
  if (!pendingRel) {
    throw new CheesesError(404, "NOT_FOUND", "未找到对应的候选关系，请刷新后重试。");
  }
  const loaded = loadDecisionsFile(kernel.libraryRealDir);
  const existing: DecisionEntry[] = [...(loaded.exists ? loaded.file.decisions : [])];
  const entry = buildRelationRejectionDecision(
    pendingRel.source_name,
    pendingRel.relation_type,
    pendingRel.target_name,
  );
  const alreadyExists = existing.some((e) => e.fingerprint === entry.fingerprint);
  if (!alreadyExists) {
    existing.push(entry);
  }
  const updatedFile = { spec_version: SPEC_VERSION, decisions: existing };
  await kernel.atomicWriteRel("ontology/decisions.yaml", serializeYamlFile(updatedFile));
  kernel.store.setDecisions(existing);
  kernel.store.deletePendingRelation(pendingRelId);
  return { rejected: true };
}

/** 归并组成员的 pending 行形状（CommandKernel.store 读通道）。 */
type PendingRow = NonNullable<ReturnType<ReadModelStore["getPendingConcept"]>>;

/** 具备 P2 单事务归并原语的 store 形状（SqliteFtsReadModelStore 已实现）。 */
type AtomicClusterMergeStore = ReadModelStore & {
  applyClusterMergePending(
    merged: PendingConcept,
    memberKeys: readonly string[],
    clusterId: string,
  ): void;
};

/**
 * 结构化能力探测（无类型断言、不改 ReadModelStore 接口）：store 是否提供单事务归并
 * 原语 `applyClusterMergePending`。未跟进该原语的备用 ReadModelStore 实现回落既有
 * 三步非原子路径（终态一致，仅缺事务边界）。
 */
function supportsAtomicClusterMerge(store: ReadModelStore): store is AtomicClusterMergeStore {
  return (
    "applyClusterMergePending" in store && typeof store.applyClusterMergePending === "function"
  );
}
