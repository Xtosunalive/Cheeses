import {
  CheesesError,
  type Concept,
  type DecisionEntry,
  type DuplicateConceptNotice,
  MAX_KEY_POINTS,
  MAX_SUMMARY_LENGTH,
  type PendingConcept,
  type PendingRelation,
  SPEC_VERSION,
  type StashPendingConceptRequest,
  type StashPendingConceptResponse,
  acyclicRelationTypeKeys,
  isAiCandidateRelationType,
  normalizeTerm,
} from "@cheeses/shared";
import { confirmConceptImpl } from "./command-concepts.js";
import type { CommandKernel } from "./command.js";
import { isBlacklistedRelPath } from "./ignore-paths.js";
import { loadDecisionsFile } from "./loader-truth.js";
import { serializeYamlFile } from "./loader-yaml.js";
import type { ActorFilter } from "./member-source-dirs.js";
import { suggestedDomainIdsForConfirm } from "./pending-domain-suggestion.js";
import { verifyEvidenceByteLevel } from "./validator-ai.js";
import { validateDomainIdsExist } from "./validator-concept-inputs.js";
import { validateAcyclicRelation, validateRelationEndpoints } from "./validator-relations.js";
import {
  validateConceptKnowledgeGranularity,
  validateConceptNameNotEmpty,
  validateProperties,
  validateRelationRationale,
} from "./validator.js";

/**
 * v1.4（ADR-086 / ADR-087）派生暂存与候选关系端点联动确认原语（从 command-concepts /
 * command-proposals 拆出保持单文件 ≤ 400 行，均在 Command 串行队列内解锁执行）：
 * - `stashPendingConceptImpl`：`POST /api/concepts/pending` 划词 1 击暂存 / 速收模式；
 *   仅写 `.cheeses/index.sqlite`（绝不写 `concepts/*.md` 或用户原 `.md`）；撞同名已确认
 *   概念返回 `matched_certified` 引导关联或另建；命中旧驳回指纹时按人工显式覆写清除该条。
 * - `cascadeConfirmRelationEndpointsImpl`：候选关系 `cascade_confirm_endpoints: true` 联动确认——
 *   先零写盘完成全部端点 VAL-01/03/05 + 关系 VAL-02/04 预校验（任一失败 422 且 0 文件落盘），
 *   全部通过后再逐个落盘缺失端点概念页并回传新 Concept ID。
 */

export async function stashPendingConceptImpl(
  kernel: CommandKernel,
  input: StashPendingConceptRequest,
  actorUserId?: string,
): Promise<StashPendingConceptResponse> {
  validateConceptNameNotEmpty(input.name);
  const name = input.name.trim();
  const norm = normalizeTerm(name);
  if (!norm) {
    throw new CheesesError(422, "VALIDATION_ERROR", "概念名称不能为空。");
  }

  // VAL-08：目标文档必须存在、未拉黑，且 evidence.locator 与 excerpt 逐字对应真实行
  const ignorePaths = kernel.store.getOntology().ignore_paths;
  const doc = kernel.store.getDocumentById(input.evidence.document_id);
  if (
    !doc ||
    doc.document.excluded_by_blacklist ||
    isBlacklistedRelPath(doc.document.relative_path, ignorePaths) ||
    doc.content_markdown === undefined
  ) {
    throw new CheesesError(404, "NOT_FOUND", "未找到对应的来源文档或该文档已排除，请刷新后重试。");
  }
  verifyEvidenceByteLevel({
    content: doc.content_markdown,
    locator: input.evidence.locator,
    excerpt: input.evidence.excerpt,
  });

  // EC-17 ③：撞已有活跃已确认概念（同名或别名）→ 不建重复 pending，返回匹配项引导「关联此句 / 另建」
  const matchedConcepts: DuplicateConceptNotice[] = [];
  for (const concept of kernel.getCurrentConcepts().values()) {
    if (concept.certification !== "certified" || concept.lifecycle !== "active") {
      continue;
    }
    if (normalizeTerm(concept.name) === norm) {
      // v2.0 M18（R18 / 剧本 21 ②）：certified 撞名消歧锚点（owner 恒 null，created_by 为确认人）
      matchedConcepts.push({
        id: concept.id,
        name: concept.name,
        summary: concept.summary,
        match_type: "name",
        owner_user_id: null,
        created_by_user_id: concept.created_by_user_id ?? null,
      });
    } else if (concept.aliases.some((alias) => normalizeTerm(alias) === norm)) {
      matchedConcepts.push({
        id: concept.id,
        name: concept.name,
        summary: concept.summary,
        match_type: "alias",
        owner_user_id: null,
        created_by_user_id: concept.created_by_user_id ?? null,
      });
    }
  }
  if (matchedConcepts.length > 0) {
    return { status: "matched_certified", matched_concepts: matchedConcepts };
  }

  // 人工显式覆写旧驳回记录：若 decisions.yaml 含该词对本篇（或无文档绑定）的旧驳回条目，清除之
  const fingerprint = `concept:${norm}`;
  const loadedDecisions = loadDecisionsFile(kernel.libraryRealDir);
  if (loadedDecisions.exists) {
    const filtered: DecisionEntry[] = loadedDecisions.file.decisions.filter(
      (entry) =>
        !(
          entry.kind === "concept" &&
          entry.fingerprint === fingerprint &&
          (!entry.document_id || entry.document_id === input.evidence.document_id)
        ),
    );
    if (filtered.length !== loadedDecisions.file.decisions.length) {
      await kernel.atomicWriteRel(
        "ontology/decisions.yaml",
        serializeYamlFile({ spec_version: SPEC_VERSION, decisions: filtered }),
      );
      kernel.store.setDecisions(filtered);
    }
  }

  const canonicalEvidence = {
    document_id: doc.document.id,
    relative_path: doc.document.relative_path,
    content_hash: doc.document.content_hash,
    locator: input.evidence.locator.trim(),
    excerpt: input.evidence.excerpt.trim(),
  };

  const existing = kernel.store.getPendingConcept(norm);
  if (existing) {
    const alreadyHasEvidence = existing.evidence.some(
      (ev) =>
        ev.document_id === canonicalEvidence.document_id &&
        ev.locator === canonicalEvidence.locator &&
        ev.excerpt === canonicalEvidence.excerpt,
    );
    const updated = {
      pending_key: existing.pending_key,
      origin: existing.origin ?? ("wikilink" as const),
      run_id: existing.run_id ?? "",
      name: existing.name,
      certification: "pending" as const,
      draft_summary: existing.draft_summary ?? "",
      draft_key_points: existing.draft_key_points ?? [],
      draft_aliases: existing.draft_aliases ?? [],
      draft_properties: existing.draft_properties ?? {},
      owner_user_id: existing.owner_user_id ?? doc.document.author_user_id ?? actorUserId ?? null,
      evidence: alreadyHasEvidence ? existing.evidence : [...existing.evidence, canonicalEvidence],
    };
    kernel.store.upsertPendingConcept(updated);
    return { status: "appended", pending: updated };
  }

  const created = {
    pending_key: norm,
    origin: "manual_selection" as const,
    run_id: "",
    name,
    certification: "pending" as const,
    draft_summary: "",
    draft_key_points: [] as string[],
    draft_aliases: [] as string[],
    draft_properties: {},
    owner_user_id: doc.document.author_user_id ?? actorUserId ?? null,
    evidence: [canonicalEvidence],
  };
  kernel.store.upsertPendingConcept(created);
  return { status: "created", pending: created };
}

/** 判定待确认概念草稿是否已满足 VAL-03（简介 1–140 字 + 要点 0–5 条 + 出处 ≥1 条）。 */
export function isPendingDraftReadyToConfirm(pending: PendingConcept | undefined): boolean {
  if (!pending) return false;
  const summary = (pending.draft_summary ?? "").trim();
  const summaryLen = Array.from(summary).length;
  const points = (pending.draft_key_points ?? []).map((p) => p.trim()).filter(Boolean);
  return (
    summaryLen > 0 &&
    summaryLen <= MAX_SUMMARY_LENGTH &&
    points.length <= MAX_KEY_POINTS &&
    pending.evidence.length >= 1
  );
}

/**
 * 候选关系端点联动确认（ADR-087）：先 0 写盘预校验全部 pending 端点与目标关系，
 * 任一失败即 422 中止且 0 文件落盘；全部通过后再依次落盘缺失端点并返回新 Concept ID。
 */
export async function cascadeConfirmRelationEndpointsImpl(
  kernel: CommandKernel,
  pendingRel: PendingRelation,
  relationType: string,
  rationale: string,
  actor?: ActorFilter,
): Promise<{
  readonly sourceId: string;
  readonly targetId: string;
  readonly confirmedConcepts: Concept[];
}> {
  const ontology = kernel.store.getOntology();
  const registeredType = ontology.relation_types.find((def) => def.key === relationType);
  if (!registeredType || !isAiCandidateRelationType(relationType, ontology.relation_types)) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `关系类型「${relationType}」未注册或未开放给 AI 候选关系。`,
    );
  }
  validateRelationRationale(rationale);

  // 收集去重后的待转正端点
  const pendingEndpoints = new Map<string, { readonly key: string; readonly label: string }>();
  if (pendingRel.source_ref_kind === "pending") {
    pendingEndpoints.set(pendingRel.source_ref, {
      key: pendingRel.source_ref,
      label: pendingRel.source_name,
    });
  }
  if (pendingRel.target_ref_kind === "pending") {
    pendingEndpoints.set(pendingRel.target_ref, {
      key: pendingRel.target_ref,
      label: pendingRel.target_name,
    });
  }

  // Phase 1：全量预校验（0 写盘）
  const simConcepts = new Map<string, Concept>(kernel.getCurrentConcepts());
  const pendingRowsToConfirm: PendingConcept[] = [];
  for (const { key, label } of pendingEndpoints.values()) {
    const row = kernel.store.getPendingConcept(key);
    if (!row) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        `待确认端点「${label}」已不存在或已被处理，请刷新后重试。`,
      );
    }
    const summary = (row.draft_summary ?? "").trim();
    const keyPoints = (row.draft_key_points ?? []).map((p) => p.trim()).filter(Boolean);
    validateConceptNameNotEmpty(row.name);
    validateConceptKnowledgeGranularity({
      summary,
      key_points: keyPoints,
      requireEvidence: true,
      evidence: row.evidence,
    });
    validateProperties(row.draft_properties ?? {});
    // ADR-095 ④：联动确认同样采用各自首个建议域（无建议落默认域），与读侧「建议归入」组头同口径
    const domainIds = suggestedDomainIdsForConfirm(kernel.store, row.evidence, actor);
    validateDomainIdsExist(domainIds, ontology.domains);
    pendingRowsToConfirm.push(row);

    const simId = `sim-pending:${key}`;
    simConcepts.set(simId, {
      id: simId,
      name: row.name.trim(),
      aliases: row.draft_aliases ?? [],
      summary,
      key_points: keyPoints,
      tags: [],
      domain_ids: domainIds,
      properties: row.draft_properties ?? {},
      certification: "certified",
      lifecycle: "active",
      format_status: "valid",
      note_path: `concepts/${row.name.trim()}.md`,
      ontology_version: kernel.store.getMeta().currentOntologyVersion + 1,
      evidence: row.evidence,
    });
  }

  const simSourceId =
    pendingRel.source_ref_kind === "pending"
      ? `sim-pending:${pendingRel.source_ref}`
      : pendingRel.source_ref;
  const simTargetId =
    pendingRel.target_ref_kind === "pending"
      ? `sim-pending:${pendingRel.target_ref}`
      : pendingRel.target_ref;
  const existingRelations = kernel.store.listRelations();
  validateRelationEndpoints(simSourceId, simTargetId, relationType, simConcepts, existingRelations);
  validateAcyclicRelation(
    existingRelations,
    { source_id: simSourceId, target_id: simTargetId, relation_type: relationType },
    acyclicRelationTypeKeys(ontology.relation_types),
  );

  // Phase 2：全部前置校验通过后，依次落盘缺失端点概念页
  const confirmedByKey = new Map<string, Concept>();
  const confirmedConcepts: Concept[] = [];
  for (const row of pendingRowsToConfirm) {
    const res = await confirmConceptImpl(kernel, {
      pending_key: row.pending_key,
      name: row.name.trim(),
      aliases: row.draft_aliases ?? [],
      summary: (row.draft_summary ?? "").trim(),
      key_points: (row.draft_key_points ?? []).map((p) => p.trim()).filter(Boolean),
      tags: [],
      properties: row.draft_properties ?? {},
      evidence: row.evidence,
      domain_ids: suggestedDomainIdsForConfirm(kernel.store, row.evidence, actor),
    });
    confirmedByKey.set(row.pending_key, res.concept);
    confirmedConcepts.push(res.concept);
  }

  const sourceId =
    pendingRel.source_ref_kind === "pending"
      ? confirmedByKey.get(pendingRel.source_ref)!.id
      : pendingRel.source_ref;
  const targetId =
    pendingRel.target_ref_kind === "pending"
      ? confirmedByKey.get(pendingRel.target_ref)!.id
      : pendingRel.target_ref;

  return { sourceId, targetId, confirmedConcepts };
}
