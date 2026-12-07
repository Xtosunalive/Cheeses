import type { ChangeProposal, ProposalStatus } from "@cheeses/shared";

export const PROPOSAL_STATUS_META: Record<
  ProposalStatus,
  { label: string; color: "processing" | "success" | "error" | "warning" | "default" }
> = {
  pending: { label: "待审阅", color: "processing" },
  approved: { label: "已批准", color: "success" },
  rejected: { label: "已驳回", color: "error" },
  superseded: { label: "已过期", color: "warning" },
  withdrawn: { label: "已撤回", color: "default" },
};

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
};

export function formatFieldLabel(field: string): string {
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
  return ACTION_LABELS[actionId] ?? "变更提案";
}

export function getProposalTargetTitle(proposal: ChangeProposal): string {
  const patchName =
    typeof proposal.patch_payload?.name === "string" ? proposal.patch_payload.name : "";
  const baseName =
    typeof proposal.base_snapshot?.name === "string" ? proposal.base_snapshot.name : "";
  return patchName || baseName || proposal.target_id;
}

export function formatPatchValuePreview(value: unknown): string {
  if (value === null || value === undefined) return "（空）";
  if (typeof value === "string") return value || "（空）";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "（空列表）";
    return value.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join("、");
  }
  return JSON.stringify(value);
}
