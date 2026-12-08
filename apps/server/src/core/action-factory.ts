import type {
  AuthContext,
  Concept,
  Domain,
  ErrorCode,
  UpdateConceptRequest,
} from "@cheeses/shared";
import { type RiskPolicyEntry, findRiskPolicyByActionId } from "./risk-policy.js";

/**
 * TALOS 风险执行器与裁决辅助（ADR-088 / ADR-091 / ADR-094 / 契约 07 §4.3）：
 * 供 Wave 2 路由与治理服务直接判定「直行 / 返 202 转提案 / 返 401|403 拒绝」。
 */

export type RiskDecision =
  | { readonly decision: "allow"; readonly policy: RiskPolicyEntry }
  | {
      readonly decision: "create_proposal";
      readonly policy: RiskPolicyEntry;
      readonly assignee_steward_ids: readonly string[];
    }
  | {
      readonly decision: "deny";
      readonly status: 401 | 403;
      readonly code: ErrorCode;
      readonly message: string;
      readonly policy: RiskPolicyEntry;
    };

export function isStewardForDomains(
  auth: AuthContext,
  domainIds: readonly string[],
  domains: readonly Domain[] = [],
): boolean {
  if (auth.kind !== "user") return false;
  if (auth.system_role === "owner") return true;
  if (domainIds.length === 0) return false;
  const targetSet = new Set(domainIds);
  if (auth.steward_domain_ids.some((id) => targetSet.has(id))) {
    return true;
  }
  return domains.some(
    (domain) => targetSet.has(domain.id) && (domain.steward_user_ids ?? []).includes(auth.user_id),
  );
}

/**
 * 多域概念与跨域关系的 Steward 派单集合（契约 07 §4.3）：
 * 取全部所属域 `steward_user_ids` 并集；若均无指派 Steward，则回落 `fallbackOwnerIds`。
 */
export function resolveStewardAssignees(
  domainIds: readonly string[],
  domains: readonly Domain[],
  fallbackOwnerIds: readonly string[] = [],
): string[] {
  const targetSet = new Set(domainIds);
  const assignees = new Set<string>();
  for (const domain of domains) {
    if (!targetSet.has(domain.id)) continue;
    for (const uid of domain.steward_user_ids ?? []) {
      if (uid) assignees.add(uid);
    }
  }
  if (assignees.size === 0) {
    for (const ownerId of fallbackOwnerIds) {
      if (ownerId) assignees.add(ownerId);
    }
  }
  return [...assignees];
}

/**
 * ADR-094 候选隔离判定：AI 待确认 `pending` 候选仅作者本人与 Owner 可见并可处理。
 */
export function canAccessPendingCandidate(
  auth: AuthContext,
  ownerUserId: string | null | undefined,
): boolean {
  if (auth.kind !== "user") return false;
  if (auth.system_role === "owner") return true;
  if (!ownerUserId) return false;
  return ownerUserId === auth.user_id;
}

function stringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function hasRemovedStringItem(
  currentItems: readonly string[] | undefined,
  nextItems: readonly string[] | undefined,
): boolean {
  if (!currentItems || nextItems === undefined) return false;
  const nextSet = new Set(nextItems.map((item) => item.trim()).filter(Boolean));
  return currentItems.some((item) => {
    const trimmed = item.trim();
    return trimmed.length > 0 && !nextSet.has(trimmed);
  });
}

/**
 * 区分 `PATCH /api/concepts/:id` 的 L1 追加 vs L3 正式定义修改（契约 07 §4.3）：
 * - 修改 `name` / `summary` / `key_points`、移出 `evidence`，或移除现有 `aliases` / `tags` / `domain_ids` -> `L3`
 * - 仅追加 `aliases` / `tags` / `domain_ids` / `evidence` 或修改自由属性 -> `L1`
 */
export function classifyConceptUpdateRisk(
  current: Pick<Concept, "name" | "summary" | "key_points"> &
    Partial<Pick<Concept, "aliases" | "tags" | "domain_ids">>,
  patch: Pick<
    UpdateConceptRequest,
    "name" | "summary" | "key_points" | "remove_evidence" | "aliases" | "tags" | "domain_ids"
  >,
): "L1" | "L3" {
  if (patch.name.trim() !== current.name) return "L3";
  if (patch.summary.trim() !== current.summary) return "L3";
  if (!stringArraysEqual(patch.key_points, current.key_points)) return "L3";
  if (patch.remove_evidence && patch.remove_evidence.length > 0) return "L3";
  if (hasRemovedStringItem(current.aliases, patch.aliases)) return "L3";
  if (hasRemovedStringItem(current.tags, patch.tags)) return "L3";
  if (hasRemovedStringItem(current.domain_ids, patch.domain_ids)) return "L3";
  return "L1";
}

export function canDirectExecuteConceptWrite(
  auth: AuthContext,
  riskTier: "L1" | "L3",
  domainIds: readonly string[],
  domains: readonly Domain[] = [],
): boolean {
  if (auth.kind !== "user") return false;
  if (riskTier === "L1") return true;
  return isStewardForDomains(auth, domainIds, domains);
}

export function evaluateRiskAction(params: {
  readonly auth: AuthContext;
  readonly actionId: string;
  readonly targetDomainIds?: readonly string[];
  readonly domains?: readonly Domain[];
  readonly targetOwnerUserId?: string | null;
  readonly isCrossAuthor?: boolean;
  readonly isCrossDomain?: boolean;
  readonly isSelfOwned?: boolean;
  readonly fallbackOwnerIds?: readonly string[];
}): RiskDecision {
  const policy = findRiskPolicyByActionId(params.actionId) ?? {
    action_id: params.actionId,
    method: "POST" as const,
    path_pattern: "",
    risk_tier: "L3" as const,
    min_role: "owner" as const,
    allow_proposal_fallback: false,
    description: "未在声明表显式列出的动作默认仅限 Owner",
  };

  if (params.auth.kind === "anonymous") {
    return {
      decision: "deny",
      status: 401,
      code: "UNAUTHORIZED",
      message: "请先登录后再执行该操作。",
      policy,
    };
  }
  if (params.auth.kind !== "user") {
    return {
      decision: "deny",
      status: 403,
      code: "ROLE_FORBIDDEN",
      message: "当前身份没有执行该写操作的权限。",
      policy,
    };
  }

  if (policy.min_role === "authenticated") {
    return { decision: "allow", policy };
  }

  if (policy.min_role === "owner") {
    if (params.auth.system_role === "owner") {
      return { decision: "allow", policy };
    }
    return {
      decision: "deny",
      status: 403,
      code: "ROLE_FORBIDDEN",
      message: "仅系统所有者可执行该系统级配置操作。",
      policy,
    };
  }

  if (policy.min_role === "author_or_owner") {
    if (canAccessPendingCandidate(params.auth, params.targetOwnerUserId)) {
      return { decision: "allow", policy };
    }
    return {
      decision: "deny",
      status: 403,
      code: "ROLE_FORBIDDEN",
      message: "仅文档归属作者或系统所有者可处理该待确认项。",
      policy,
    };
  }

  // min_role === "owner_or_steward"
  const domains = params.domains ?? [];
  const targetDomainIds = params.targetDomainIds ?? [];
  if (params.actionId === "cluster.accept" && params.isCrossAuthor === false) {
    return { decision: "allow", policy };
  }
  if (
    params.actionId === "assist.dedupe_accept" &&
    params.isSelfOwned === true &&
    params.isCrossAuthor === false &&
    params.isCrossDomain !== true
  ) {
    return { decision: "allow", policy };
  }
  if (
    params.actionId === "assist.relation_accept" &&
    params.isSelfOwned === true &&
    params.isCrossAuthor === false &&
    params.isCrossDomain !== true
  ) {
    return { decision: "allow", policy };
  }
  if (
    (params.actionId === "relation.confirm_pending" ||
      params.actionId === "relation.reject_pending") &&
    params.isSelfOwned === true
  ) {
    return { decision: "allow", policy };
  }
  if (isStewardForDomains(params.auth, targetDomainIds, domains)) {
    return { decision: "allow", policy };
  }
  if (policy.allow_proposal_fallback) {
    return {
      decision: "create_proposal",
      policy,
      assignee_steward_ids: resolveStewardAssignees(
        targetDomainIds,
        domains,
        params.fallbackOwnerIds,
      ),
    };
  }
  return {
    decision: "deny",
    status: 403,
    code: "ROLE_FORBIDDEN",
    message: "仅目标知识域维护者或系统所有者可执行该操作。",
    policy,
  };
}
