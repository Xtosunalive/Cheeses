import {
  type AuthContext,
  CheesesError,
  type DedupeAcceptRequest,
  type DedupeAmbiguityReason,
} from "@cheeses/shared";
import { canAccessPendingCandidate } from "../../core/action-factory.js";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import { isShortEnglishTerm } from "../../core/normalize.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { readOrgUserDirectory } from "../ai/index.js";

/** 去重端点现值（concept / pending 统一视图，供权限校验、歧义重算与风险派单域解析）。 */
export interface AssistRefInfo {
  readonly ref_kind: "concept" | "pending";
  readonly ref_id: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly domain_ids: readonly string[];
  readonly owner_user_id: string | null;
}

export function resolveRefInfo(
  store: ReadModelStore,
  refKind: "concept" | "pending",
  refId: string,
): AssistRefInfo | null {
  if (refKind === "concept") {
    const runtime = store.getConceptById(refId);
    if (!runtime) return null;
    return {
      ref_kind: refKind,
      ref_id: refId,
      name: runtime.concept.name,
      aliases: runtime.concept.aliases,
      domain_ids: [...runtime.concept.domain_ids],
      owner_user_id: runtime.concept.created_by_user_id ?? null,
    };
  }
  const pending = store.getPendingConcept(refId);
  if (!pending) return null;
  const domainIds = new Set<string>();
  for (const ev of pending.evidence) {
    for (const id of store.getDocumentById(ev.document_id)?.resolved_domain_ids ?? []) {
      domainIds.add(id);
    }
  }
  return {
    ref_kind: refKind,
    ref_id: refId,
    name: pending.name,
    aliases: pending.draft_aliases ?? [],
    domain_ids: [...domainIds],
    owner_user_id: pending.owner_user_id ?? null,
  };
}

/** ADR-094 候选作者隔离写门：他人私有 pending 严禁非本人/非 Owner 采纳或忽略（403）。 */
export function assertPendingRefAccessible(auth: AuthContext, ref: AssistRefInfo | null): void {
  if (!ref || ref.ref_kind !== "pending") return;
  if (!canAccessPendingCandidate(auth, ref.owner_user_id)) {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "仅候选归属作者或系统所有者可处理该待确认候选。");
  }
}

export function assertRefExists(ref: AssistRefInfo | null): AssistRefInfo {
  if (!ref) {
    throw new CheesesError(404, "NOT_FOUND", "去重候选的端点实体已不存在，请刷新后重试。");
  }
  return ref;
}

/** 与探测器同口径的歧义 / 跨人 / 跨域现值重算（VAL-14 短英文词 + 跨域强制标歧义）。 */
export function recomputeCandidateFlags(
  left: AssistRefInfo,
  right: AssistRefInfo,
): {
  readonly reasons: DedupeAmbiguityReason[];
  readonly crossAuthor: boolean;
  readonly crossDomain: boolean;
} {
  const reasons: DedupeAmbiguityReason[] = [];
  if (isShortEnglishTerm(left.name) || isShortEnglishTerm(right.name)) {
    reasons.push("short_english_term");
  }
  const crossDomain =
    left.domain_ids.length > 0 &&
    right.domain_ids.length > 0 &&
    left.domain_ids.every((id) => !right.domain_ids.includes(id));
  if (crossDomain) reasons.push("cross_domain");
  const crossAuthor =
    left.owner_user_id !== null &&
    right.owner_user_id !== null &&
    left.owner_user_id !== right.owner_user_id;
  return { reasons, crossAuthor, crossDomain };
}

/** 归并主端解析（与 command-assist 同语义：概念侧优先为主，概念对取 primary_side）。 */
export function resolvePrimaryAndSecondaryRefs(
  input: DedupeAcceptRequest,
  left: AssistRefInfo,
  right: AssistRefInfo,
): { readonly primary: AssistRefInfo; readonly secondary: AssistRefInfo } {
  const leftIsConcept = left.ref_kind === "concept";
  const rightIsConcept = right.ref_kind === "concept";
  if (leftIsConcept && !rightIsConcept) return { primary: left, secondary: right };
  if (rightIsConcept && !leftIsConcept) return { primary: right, secondary: left };
  return input.primary_side === "right"
    ? { primary: right, secondary: left }
    : { primary: left, secondary: right };
}

/** 跨人出处标注（org 只读目录消歧标签，仅入提案快照出处，不入 LLM 链路）。 */
export function buildCrossAuthorProvenance(
  collab: CollabSqliteEngine,
  userIds: readonly (string | null)[],
): Record<string, unknown> {
  const directory = readOrgUserDirectory(collab);
  const authors = userIds
    .filter((id): id is string => typeof id === "string")
    .map((id) => directory.displayLabelOf(id))
    .filter((label): label is string => label !== null);
  return { cross_author: true, authors };
}
