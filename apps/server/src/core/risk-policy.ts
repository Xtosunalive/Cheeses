import { API_PATHS, type RiskTier } from "@cheeses/shared";
import { SYSTEM_RISK_POLICY_TABLE } from "./risk-policy-system.js";

/**
 * TALOS 自研三档风险声明表（ADR-088 / ADR-094 / 契约 07 §4.3）：
 * - `L1`: 低风险直行（作者自理候选、文档认领、仅追加集合字段的 3-Way 合并等）；
 * - `L2`: 中风险条件直行（同作者归并 L1 / 跨作者归并或候选关系确认对 Contributor 转提案）；
 * - `L3`: 高风险受控（改定义/删改关系对 Contributor 强制转 `ChangeProposal` 返 202；系统配置仅 Owner 直返 403）。
 */

export type PolicyMinRole = "authenticated" | "author_or_owner" | "owner_or_steward" | "owner";

export interface RiskPolicyEntry {
  readonly action_id: string;
  readonly method: "POST" | "PATCH" | "PUT" | "DELETE";
  readonly path_pattern: string;
  readonly risk_tier: RiskTier;
  readonly min_role: PolicyMinRole;
  readonly allow_proposal_fallback: boolean;
  readonly description: string;
}

function p(
  action_id: string,
  method: RiskPolicyEntry["method"],
  path_pattern: string,
  risk_tier: RiskTier,
  min_role: PolicyMinRole,
  allow_proposal_fallback: boolean,
  description: string,
): RiskPolicyEntry {
  return {
    action_id,
    method,
    path_pattern,
    risk_tier,
    min_role,
    allow_proposal_fallback,
    description,
  };
}

const CONTENT_RISK_POLICY_TABLE: readonly RiskPolicyEntry[] = [
  p(
    "concept.stash_pending",
    "POST",
    API_PATHS.CONCEPTS_PENDING,
    "L1",
    "authenticated",
    false,
    "划词暂存待确认概念候选",
  ),
  p(
    "document.claim_author",
    "PATCH",
    API_PATHS.DOCUMENT_AUTHOR,
    "L1",
    "authenticated",
    false,
    "未归私有目录文档作者认领或 Owner 指派",
  ),
  p(
    "document.acknowledge",
    "POST",
    API_PATHS.DOCUMENT_ACKNOWLEDGE,
    "L1",
    "authenticated",
    false,
    "确认原文最新哈希已阅同步",
  ),
  p(
    "cluster.split",
    "POST",
    API_PATHS.CONCEPT_CLUSTER_SPLIT,
    "L1",
    "authenticated",
    false,
    "拆开同义归并建议组",
  ),
  p(
    "concept.confirm",
    "POST",
    API_PATHS.CONCEPTS_CONFIRM,
    "L1",
    "author_or_owner",
    false,
    "确认本人文档待确认概念转正",
  ),
  p(
    "concept.batch_confirm",
    "POST",
    API_PATHS.CONCEPTS_BATCH_CONFIRM,
    "L1",
    "author_or_owner",
    false,
    "批量确认本人文档待确认概念",
  ),
  p(
    "concept.reject",
    "POST",
    API_PATHS.CONCEPTS_REJECT,
    "L1",
    "author_or_owner",
    false,
    "忽略本人文档待确认概念候选",
  ),
  p(
    "concept.batch_reject",
    "POST",
    API_PATHS.CONCEPTS_BATCH_REJECT,
    "L1",
    "author_or_owner",
    false,
    "批量忽略本人文档待确认概念候选",
  ),
  p(
    "concept.update_l1",
    "PATCH",
    API_PATHS.CONCEPT_BY_ID,
    "L1",
    "authenticated",
    true,
    "仅追加 aliases/tags/domain_ids/evidence 或属性",
  ),
  p(
    "concept.update_l3",
    "PATCH",
    API_PATHS.CONCEPT_BY_ID,
    "L3",
    "owner_or_steward",
    true,
    "修改 name/summary/key_points 或移出 evidence",
  ),
  p(
    "concept.create",
    "POST",
    API_PATHS.CONCEPTS,
    "L3",
    "owner_or_steward",
    true,
    "直接新建已确认概念",
  ),
  p(
    "concept.wiki_apply",
    "POST",
    API_PATHS.CONCEPT_WIKI_APPLY,
    "L3",
    "owner_or_steward",
    true,
    "应用 LLM 综述正文至概念真身",
  ),
  p(
    "cluster.accept",
    "POST",
    API_PATHS.CONCEPT_CLUSTER_ACCEPT,
    "L2",
    "owner_or_steward",
    true,
    "同义归并组采纳（同作者 L1 / 跨作者转提案）",
  ),
  p(
    "relation.create",
    "POST",
    API_PATHS.RELATIONS,
    "L3",
    "owner_or_steward",
    true,
    "新建概念正式语义关系",
  ),
  p(
    "relation.delete",
    "DELETE",
    API_PATHS.RELATION_BY_ID,
    "L3",
    "owner_or_steward",
    true,
    "删除概念正式语义关系",
  ),
  p(
    "relation.confirm_pending",
    "POST",
    API_PATHS.RELATION_PENDING_CONFIRM,
    "L2",
    "owner_or_steward",
    true,
    "确认 AI 候选关系（本人文档/pending L1 自理；非本人已确认端点转提案）",
  ),
  p(
    "relation.reject_pending",
    "POST",
    API_PATHS.RELATION_PENDING_REJECT,
    "L2",
    "owner_or_steward",
    true,
    "驳回 AI 候选关系（本人文档/pending L1 自理；非本人已确认端点转提案）",
  ),
  p(
    "passage_link.create",
    "POST",
    API_PATHS.PASSAGE_LINKS,
    "L1",
    "authenticated",
    false,
    "创建本机/单库原段自愿关联",
  ),
  p(
    "passage_link.delete",
    "DELETE",
    API_PATHS.PASSAGE_LINK_BY_ID,
    "L1",
    "author_or_owner",
    false,
    "撤销原段自愿关联",
  ),
  p(
    "passage_link.rebind",
    "PATCH",
    API_PATHS.PASSAGE_LINK_REBIND,
    "L1",
    "author_or_owner",
    false,
    "同篇人工重指认失配原段关联",
  ),
  p(
    "ai.discovery_run",
    "POST",
    API_PATHS.AI_DISCOVERY_RUN,
    "L1",
    "authenticated",
    false,
    "触发 AI 知识发现",
  ),
  p(
    "ai.discovery_job_start",
    "POST",
    API_PATHS.AI_DISCOVERY_JOBS,
    "L1",
    "authenticated",
    false,
    "启动单飞异步批量 AI 发现作业",
  ),
  p(
    "ai.wiki_draft",
    "POST",
    API_PATHS.AI_WIKI_DRAFT,
    "L1",
    "authenticated",
    false,
    "生成概念综述草稿",
  ),
  p(
    "ai.wiki_draft_delete",
    "DELETE",
    API_PATHS.AI_WIKI_DRAFT_BY_CONCEPT,
    "L1",
    "authenticated",
    false,
    "丢弃概念综述草稿",
  ),
  p(
    "governance.proposal_create",
    "POST",
    API_PATHS.GOVERNANCE_PROPOSALS,
    "L2",
    "authenticated",
    false,
    "手动提交或冲突一键转变更提案",
  ),
  p(
    "governance.proposal_approve",
    "POST",
    API_PATHS.GOVERNANCE_PROPOSAL_APPROVE,
    "L3",
    "owner_or_steward",
    false,
    "Steward / Owner 批准变更提案",
  ),
  p(
    "governance.proposal_reject",
    "POST",
    API_PATHS.GOVERNANCE_PROPOSAL_REJECT,
    "L3",
    "owner_or_steward",
    false,
    "Steward / Owner 驳回变更提案",
  ),
  p(
    "governance.proposal_withdraw",
    "POST",
    API_PATHS.GOVERNANCE_PROPOSAL_WITHDRAW,
    "L1",
    "author_or_owner",
    false,
    "提交人撤回本人待审变更提案",
  ),
  p(
    "assist.dedupe_accept",
    "POST",
    API_PATHS.ASSIST_DEDUPE_ACCEPT,
    "L2",
    "owner_or_steward",
    true,
    "采纳确定性去重归并（单人同域 L1 直写 / 跨人跨域转 Steward 提案）",
  ),
  p(
    "assist.dedupe_batch_accept",
    "POST",
    API_PATHS.ASSIST_DEDUPE_BATCH_ACCEPT,
    "L2",
    "owner_or_steward",
    true,
    "批量采纳非歧义去重归并（VAL-14 歧义项 422 拦截，逐条过 TALOS）",
  ),
  p(
    "assist.dedupe_reject",
    "POST",
    API_PATHS.ASSIST_DEDUPE_REJECT,
    "L1",
    "authenticated",
    false,
    "忽略去重候选并写入 decisions.yaml（kind=dedupe）",
  ),
  p(
    "assist.relation_accept",
    "POST",
    API_PATHS.ASSIST_RELATION_ACCEPT,
    "L2",
    "owner_or_steward",
    true,
    "采纳建图建议落盘（单人本人同域直写 / 跨人跨域转 Steward 提案）",
  ),
  p(
    "assist.relation_reject",
    "POST",
    API_PATHS.ASSIST_RELATION_REJECT,
    "L1",
    "authenticated",
    false,
    "忽略建图建议并写入 decisions.yaml（kind=relation_suggestion）",
  ),
];

export const RISK_POLICY_TABLE: readonly RiskPolicyEntry[] = [
  ...CONTENT_RISK_POLICY_TABLE,
  ...SYSTEM_RISK_POLICY_TABLE,
];

const POLICY_BY_ACTION_ID = new Map<string, RiskPolicyEntry>(
  RISK_POLICY_TABLE.map((entry) => [entry.action_id, entry]),
);

export function findRiskPolicyByActionId(actionId: string): RiskPolicyEntry | undefined {
  return POLICY_BY_ACTION_ID.get(actionId);
}

export function findRiskPolicyByRoute(
  method: RiskPolicyEntry["method"],
  pathPattern: string,
): RiskPolicyEntry {
  const matched = RISK_POLICY_TABLE.find(
    (entry) => entry.method === method && entry.path_pattern === pathPattern,
  );
  if (matched) return matched;
  return {
    action_id: "unlisted.write",
    method,
    path_pattern: pathPattern,
    risk_tier: "L3",
    min_role: "owner",
    allow_proposal_fallback: false,
    description: "未在声明表显式列出的写端点默认仅限 Owner",
  };
}
