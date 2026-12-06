import {
  type Concept,
  type DecisionEntry,
  type Evidence,
  type OntologyFile,
  type PendingConcept,
  type RelationTypeDef,
  normalizeTerm,
} from "@cheeses/shared";
import { isRejectedConcept } from "../../core/normalize.js";
import {
  assertCandidateRelationInContext,
  verifyEvidenceByteLevel,
} from "../../core/validator-ai.js";
import type {
  LlmClusterCandidate,
  LlmConceptCandidate,
  LlmRelationCandidate,
} from "./prompt-fence.js";

/**
 * M9 阶段 1/2 产出确定性校验门（ADR-052 / VAL-08，纯函数零 I/O）：
 * - 概念证据：locator 落在本块行区间内 + 摘录对「当次喂给模型的文本」逐字核验；
 * - 概念驳回：命中 `decisions.yaml` 概念指纹（绑定 document_id + content_hash）拦截；
 * - 候选关系：已注册类型 + `ai_candidate: true` + 双端在当次上下文 + 未驳回；
 * - 同义归并：主词/次词解析为已确认概念或本库 pending 候选，残缺组丢弃。
 * 每个门返回「放行产物 | 拒绝原因」，拒绝一律计入 `filtered_hallucination_count`。
 */

export interface ChunkGateContext {
  /** 本块覆盖的绝对行区间（1-based 含端点）。 */
  readonly start_line: number;
  readonly end_line: number;
  /** 当次喂给模型的围栏文本（PII 脱敏后）；上下文端点判定依据。 */
  readonly fed_text: string;
  /** 供字节级核验的本块原文（脱敏后、无行号前缀；首行即 `start_line`）。 */
  readonly verify_text: string;
}

/** 逐字核验一条 LLM 证据：locator 行号必须落在块区间且摘录逐字出现（幻觉拦截）。 */
export function checkLlmEvidence(input: {
  readonly evidence: ReadonlyArray<{ readonly locator: string; readonly excerpt: string }>;
  readonly chunk: ChunkGateContext;
}): { ok: true } | { ok: false; reason: string } {
  for (const ev of input.evidence) {
    const match = /^L(\d+)$/.exec(ev.locator.trim());
    const lineNo = match ? Number(match[1]) : Number.NaN;
    if (
      !Number.isInteger(lineNo) ||
      lineNo < input.chunk.start_line ||
      lineNo > input.chunk.end_line
    ) {
      return {
        ok: false,
        reason: `证据行号 ${ev.locator} 超出本次喂给模型的内容范围（L${input.chunk.start_line}-L${input.chunk.end_line}）`,
      };
    }
    try {
      // 核验文本为本块原文（首行 = start_line），故绝对行号换算为块内相对行号
      verifyEvidenceByteLevel({
        content: input.chunk.verify_text,
        locator: `L${lineNo - input.chunk.start_line + 1}`,
        excerpt: ev.excerpt,
      });
    } catch {
      return { ok: false, reason: `证据摘录未在 ${ev.locator} 逐字出现（幻觉摘录拦截）` };
    }
  }
  return { ok: true };
}

/** 概念候选是否命中永久驳回指纹（decisions.yaml，绑定文档与哈希）。 */
export function isConceptRejectedByDecisions(input: {
  readonly name: string;
  readonly documentId: string;
  readonly contentHash: string;
  readonly decisions: readonly DecisionEntry[];
}): boolean {
  return isRejectedConcept(input.decisions, input.name, input.documentId, input.contentHash);
}

/**
 * 构建「当次上下文概念名集合」：本轮模型产出的候选名 + 本库已确认概念/候选（名与别名）
 * 中其归一化名称逐字出现在本次喂给模型文本中的条目。供 VAL-08 上下文端点硬门使用。
 */
export function buildContextNameSet(input: {
  readonly fedText: string;
  readonly runCandidateNames: readonly string[];
  readonly certifiedConcepts: readonly Concept[];
  readonly pendingConcepts: readonly PendingConcept[];
}): Set<string> {
  const context = new Set<string>();
  const addIfInContext = (rawName: string): void => {
    const norm = normalizeTerm(rawName);
    if (norm.length > 0 && input.fedText.includes(rawName.trim())) {
      context.add(norm);
    }
  };
  for (const name of input.runCandidateNames) {
    addIfInContext(name);
  }
  for (const concept of input.certifiedConcepts) {
    addIfInContext(concept.name);
    for (const alias of concept.aliases) {
      addIfInContext(alias);
    }
  }
  for (const pending of input.pendingConcepts) {
    addIfInContext(pending.name);
  }
  return context;
}

export interface ResolvedRelationEndpoint {
  readonly ref_kind: "concept" | "pending";
  readonly ref: string;
  readonly name: string;
}

export interface NameIndexEntry {
  readonly normalized: string;
  readonly kind: "concept" | "pending";
  readonly ref: string;
  readonly name: string;
}

/** 名称索引：已确认概念名/别名 + 本库 pending 候选名的归一化索引（端点解析唯一依据）。 */
export function buildNameIndex(input: {
  readonly certifiedConcepts: readonly Concept[];
  readonly pendingConcepts: readonly PendingConcept[];
  readonly runCandidateNames: readonly string[];
  readonly runPendingKeyByName: ReadonlyMap<string, string>;
}): Map<string, NameIndexEntry> {
  const index = new Map<string, NameIndexEntry>();
  const put = (rawName: string, entry: NameIndexEntry): void => {
    const norm = normalizeTerm(rawName);
    if (norm.length > 0 && !index.has(norm)) {
      index.set(norm, entry);
    }
  };
  for (const concept of input.certifiedConcepts) {
    if (concept.certification !== "certified" || concept.lifecycle !== "active") {
      continue;
    }
    for (const name of [concept.name, ...concept.aliases]) {
      put(name, {
        normalized: normalizeTerm(name),
        kind: "concept",
        ref: concept.id,
        name: concept.name,
      });
    }
  }
  for (const pending of input.pendingConcepts) {
    put(pending.name, {
      normalized: normalizeTerm(pending.name),
      kind: "pending",
      ref: pending.pending_key,
      name: pending.name,
    });
  }
  for (const name of input.runCandidateNames) {
    const pendingKey = input.runPendingKeyByName.get(normalizeTerm(name));
    if (pendingKey) {
      put(name, { normalized: normalizeTerm(name), kind: "pending", ref: pendingKey, name });
    }
  }
  return index;
}

/** 端点解析：命中名称索引才可落 pending_relations（解析失败即上下文外端点）。 */
function resolveRelationEndpoint(
  name: string,
  index: ReadonlyMap<string, NameIndexEntry>,
): ResolvedRelationEndpoint | null {
  const entry = index.get(normalizeTerm(name));
  if (!entry) {
    return null;
  }
  return { ref_kind: entry.kind, ref: entry.ref, name: entry.name };
}

/** 候选关系组合门：类型/上下文/驳回全过 + 双端可解析；任一失败返回拒绝原因。 */
export function gateRelationCandidate(input: {
  readonly candidate: LlmRelationCandidate;
  readonly chunk: ChunkGateContext;
  readonly contextNames: ReadonlySet<string>;
  readonly ontology: Pick<OntologyFile, "relation_types">;
  readonly decisions: readonly DecisionEntry[];
  readonly nameIndex: ReadonlyMap<string, NameIndexEntry>;
}):
  | {
      ok: true;
      value: {
        source: ResolvedRelationEndpoint;
        target: ResolvedRelationEndpoint;
        relationType: string;
        rationale: string;
      };
    }
  | { ok: false; reason: string } {
  try {
    assertCandidateRelationInContext({
      sourceName: input.candidate.source_name,
      targetName: input.candidate.target_name,
      relationType: input.candidate.relation_type,
      contextNormalizedNames: input.contextNames,
      relationTypeDefs: input.ontology.relation_types as readonly RelationTypeDef[],
      decisions: input.decisions,
    });
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : "候选关系未通过 VAL-08 硬门",
    };
  }
  const source = resolveRelationEndpoint(input.candidate.source_name, input.nameIndex);
  const target = resolveRelationEndpoint(input.candidate.target_name, input.nameIndex);
  if (!source || !target) {
    return {
      ok: false,
      reason: "候选关系端点无法解析为已确认概念或待确认候选（上下文外端点拦截）",
    };
  }
  if (source.ref === target.ref && source.ref_kind === target.ref_kind) {
    return { ok: false, reason: "候选关系自指，已拦截" };
  }
  return {
    ok: true,
    value: {
      source,
      target,
      relationType: input.candidate.relation_type,
      rationale: input.candidate.rationale,
    },
  };
}

export interface ResolvedCluster {
  readonly target_mode: "merge_pending" | "attach_certified";
  readonly primary_key: string;
  readonly member_pending_keys: string[];
  readonly rationale: string;
}

/** 同义归并组解析门：主词解析为已确认概念（attach）或 pending（merge），次词必须全部为 pending。 */
export function gateClusterCandidate(input: {
  readonly candidate: LlmClusterCandidate;
  readonly nameIndex: ReadonlyMap<string, NameIndexEntry>;
}): { ok: true; value: ResolvedCluster } | { ok: false; reason: string } {
  const memberKeys: string[] = [];
  for (const memberName of input.candidate.member_names) {
    const resolved = resolveRelationEndpoint(memberName, input.nameIndex);
    if (resolved?.ref_kind === "pending") {
      memberKeys.push(resolved.ref);
    }
  }
  const primaryResolved = resolveRelationEndpoint(input.candidate.primary_name, input.nameIndex);
  if (!primaryResolved) {
    return {
      ok: false,
      reason: `归并组主词「${input.candidate.primary_name}」无法解析（上下文外主词拦截）`,
    };
  }
  const primaryKey = primaryResolved.ref;
  const filteredMembers = memberKeys.filter((key) => key !== primaryKey);
  if (filteredMembers.length === 0) {
    return { ok: false, reason: "归并组无有效次词（次词须为本库待确认候选），已拦截" };
  }
  return {
    ok: true,
    value: {
      target_mode: primaryResolved.ref_kind === "concept" ? "attach_certified" : "merge_pending",
      primary_key: primaryKey,
      member_pending_keys: filteredMembers,
      rationale: input.candidate.rationale,
    },
  };
}

/** LLM 概念候选 → pending 概念行的形状（脱敏还原后由管线持久化）。 */
export interface GatedConceptCandidate {
  readonly pending_key: string;
  readonly name: string;
  readonly draft_summary: string;
  readonly draft_key_points: string[];
  readonly draft_properties: Record<string, string | number | boolean>;
  readonly evidence: Evidence[];
}

/** 概念候选→pending 形状映射（证据 document 三元组由管线按当前文档补齐后传入）。 */
export function toGatedConcept(
  candidate: LlmConceptCandidate,
  restoredEvidence: Evidence[],
): GatedConceptCandidate {
  const name = candidate.name.trim();
  return {
    pending_key: normalizeTerm(name),
    name,
    draft_summary: candidate.summary.trim(),
    draft_key_points: candidate.key_points
      .map((point) => point.trim())
      .filter(Boolean)
      .slice(0, 5),
    draft_properties: { ...candidate.properties },
    evidence: restoredEvidence,
  };
}
