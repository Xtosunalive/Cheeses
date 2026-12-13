/**
 * 概念库返回态内存单例（ADR-068 ⑧ / AC-R12-05）：
 * 弹窗状态不入 URL，进概念详情前由列表视图持续写入，从详情返回挂载时恢复
 * 「组卡页码 + 弹窗打开中的组 key + 弹窗页码」并自动重开弹窗。
 * 筛选 / 切视角 / 切页签变更时由列表视图重置页码并同步更新本单例。
 * v3.5 M32：分组视角记忆迁至浏览器本地偏好（见 group-by-preference.ts），本单例不再持有。
 */

export interface ConceptViewMemory {
  /** 组卡网格当前页（1 起）。 */
  groupPage: number;
  /** 弹窗打开中的组 key；null = 弹窗未开。 */
  openGroupKey: string | null;
  /** 弹窗内页码（1 起，仅在 openGroupKey 非空时有意义）。 */
  openGroupPage: number;
}

const INITIAL_MEMORY: ConceptViewMemory = {
  groupPage: 1,
  openGroupKey: null,
  openGroupPage: 1,
};

let memory: ConceptViewMemory = { ...INITIAL_MEMORY };

export function readConceptViewMemory(): ConceptViewMemory {
  return { ...memory };
}

export function writeConceptViewMemory(patch: Partial<ConceptViewMemory>): void {
  memory = {
    groupPage: patch.groupPage ?? memory.groupPage,
    openGroupKey: patch.openGroupKey !== undefined ? patch.openGroupKey : memory.openGroupKey,
    openGroupPage: patch.openGroupPage ?? memory.openGroupPage,
  };
}

export function resetConceptViewMemory(): void {
  memory = { ...INITIAL_MEMORY };
}
