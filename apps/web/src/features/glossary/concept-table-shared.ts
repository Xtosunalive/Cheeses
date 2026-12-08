/** 概念表格视图共享常量与小工具（自 ConceptTableView 拆出守单文件 ≤ 400 行红线，AGENTS §3）。 */

/** 「未分类」筛选值与显示名（概念类型本地分组的兜底组同键）。 */
export const UNCLASSIFIED_FILTER = "__unclassified__";
export const UNCLASSIFIED_LABEL = "未分类";

/** 更新时间解析（无值 / 不可解析回退负无穷，排序稳定垫底）。 */
export function parseTimestamp(raw: string | undefined): number {
  if (!raw) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}
