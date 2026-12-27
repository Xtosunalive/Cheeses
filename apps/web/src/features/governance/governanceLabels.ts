import {
  type ChangeProposal,
  type ProposalStatus,
  type RiskTier,
  relationTypeDisplayName,
} from "@cheeses/shared";

export const PROPOSAL_STATUS_META: Record<
  ProposalStatus,
  { label: string; color: "processing" | "success" | "error" | "warning" | "default" }
> = {
  pending: { label: "待审批", color: "processing" },
  approved: { label: "已批准", color: "success" },
  rejected: { label: "已驳回", color: "error" },
  superseded: { label: "已过期", color: "warning" },
  withdrawn: { label: "已撤回", color: "default" },
  expired: { label: "已过期", color: "default" },
};

export function getProposalStatusDotTone(
  status: ProposalStatus,
): "warning" | "success" | "error" | "neutral" {
  if (status === "pending") return "warning";
  if (status === "approved") return "success";
  if (status === "rejected") return "error";
  return "neutral";
}

const RISK_TIER_LABELS: Record<RiskTier, string> = {
  L1: "低风险",
  L2: "中风险",
  L3: "高风险",
};

export function formatRiskTierLabel(tier: RiskTier): string {
  return RISK_TIER_LABELS[tier] ?? "中风险";
}

const FIELD_LABELS: Record<string, string> = {
  name: "概念名",
  summary: "简介",
  key_points: "核心要点",
  aliases: "同义词 / 别名",
  tags: "标签",
  properties: "自定义属性",
  evidence: "来源证据",
  append_evidence: "新增来源证据",
  remove_evidence: "移除来源证据",
  domain_ids: "所属知识域",
  source_id: "源概念",
  target_id: "目标概念",
  relation_type: "关系类型",
  rationale: "成立依据",
  relation_id: "关联关系",
  mode: "归并方式",
  primary_key: "主概念",
};

export function formatFieldLabel(field: string): string {
  if (field.startsWith("properties.")) {
    return `自定义属性「${field.slice("properties.".length)}」`;
  }
  return FIELD_LABELS[field] ?? field;
}

const ACTION_LABELS: Record<string, string> = {
  "concept.update": "更新概念内容",
  "concept.update_l3": "修改概念正式定义",
  "concept.create": "新建概念",
  "concept.confirm": "确认候选概念",
  "concept.wiki_apply": "应用百科草稿",
  "cluster.accept": "跨作者同义归并",
  "relation.create": "建立概念关系",
  "relation.delete": "移除概念关系",
  "relation.confirm_pending": "确认候选关系",
  "relation.reject_pending": "驳回候选关系",
};

export function formatActionLabel(actionId: string): string {
  return ACTION_LABELS[actionId] ?? "变更申请";
}

export function getProposalTargetTitle(
  proposal: ChangeProposal,
  conceptNameById?: ReadonlyMap<string, string>,
): string {
  if (proposal.target_kind === "relation") {
    const srcId =
      typeof proposal.patch_payload?.source_id === "string" ? proposal.patch_payload.source_id : "";
    const tgtId =
      typeof proposal.patch_payload?.target_id === "string" ? proposal.patch_payload.target_id : "";
    const srcName = (srcId && conceptNameById?.get(srcId)) || "已删除概念";
    const tgtName = (tgtId && conceptNameById?.get(tgtId)) || "已删除概念";
    if (srcId || tgtId) {
      return `${srcName} → ${tgtName}`;
    }
  }
  const mappedName = conceptNameById?.get(proposal.target_id);
  const patchName =
    typeof proposal.patch_payload?.name === "string" ? proposal.patch_payload.name : "";
  const baseName =
    typeof proposal.base_snapshot?.name === "string" ? proposal.base_snapshot.name : "";
  return mappedName || patchName || baseName || proposal.target_id;
}

export function formatPatchValuePreview(
  value: unknown,
  field?: string,
  conceptNameById?: ReadonlyMap<string, string>,
  domainNameById?: ReadonlyMap<string, string>,
): string {
  if (value === null || value === undefined) return "（空）";
  if (typeof value === "string") {
    if (!value) return "（空）";
    if (field === "relation_type") return relationTypeDisplayName(value);
    if ((field === "source_id" || field === "target_id") && conceptNameById) {
      return conceptNameById.get(value) ?? value;
    }
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "（空列表）";
    return value
      .map((item) => {
        if (typeof item === "string") {
          if (field === "domain_ids" && domainNameById) {
            return domainNameById.get(item) ?? item;
          }
          return item;
        }
        if (item && typeof item === "object" && "excerpt" in item) {
          return String((item as { excerpt?: unknown }).excerpt ?? "");
        }
        return JSON.stringify(item);
      })
      .filter(Boolean)
      .join("、");
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return "（空）";
    return entries.map(([k, v]) => `${k}: ${String(v)}`).join("；");
  }
  return String(value);
}
