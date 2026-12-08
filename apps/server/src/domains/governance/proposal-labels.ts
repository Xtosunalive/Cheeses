/**
 * 变更提案动作的中文展示标签单源（从 proposal-execution 抽出保持宿主 ≤400 行，
 * AGENTS §3 物理模块化红线）。未注册动作统一回落「变更申请」，绝不编造语义。
 */
const PROPOSAL_ACTION_LABELS: Record<string, string> = {
  "concept.create": "新建概念",
  "concept.update": "更新概念内容",
  "concept.update_l3": "修改概念正式定义",
  "concept.wiki_apply": "应用百科草稿",
  "cluster.accept": "跨作者同义归并",
  "relation.create": "建立概念关系",
  "relation.delete": "移除概念关系",
  "relation.confirm_pending": "确认候选关系",
  "relation.reject_pending": "驳回候选关系",
  "assist.dedupe_accept": "去重归并采纳",
  "assist.relation_accept": "建图建议落盘",
};

export function formatProposalActionLabel(actionId: string): string {
  return PROPOSAL_ACTION_LABELS[actionId] ?? "变更申请";
}
