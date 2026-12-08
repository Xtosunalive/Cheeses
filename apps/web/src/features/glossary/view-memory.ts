/**
 * 概念库返回态内存单例（ADR-068 ⑧ / AC-R12-05）：
 * 弹窗状态不入 URL，进概念详情前由列表视图持续写入，从详情返回挂载时恢复
 * 「组卡页码 + 弹窗打开中的组 key + 弹窗页码」并自动重开弹窗。
 * 筛选 / 切视角 / 切页签变更时由列表视图重置页码并同步更新本单例。
 * v3.1 M25：新增分组视角记忆（含本地分组维度 type / lifecycle，会话级兼容新值，
 * 不写 URL hash——路由白名单不感知本地维度）。
 */

import type { ConceptGroupBy } from "@cheeses/shared";
import { isConceptOverviewLocalGroupBy } from "./concept-overview-layout";

export interface ConceptViewMemory {
  /** 组卡网格当前页（1 起）。 */
  groupPage: number;
  /** 弹窗打开中的组 key；null = 弹窗未开。 */
  openGroupKey: string | null;
  /** 弹窗内页码（1 起，仅在 openGroupKey 非空时有意义）。 */
  openGroupPage: number;
  /** v3.1 M25：分组视角记忆（服务端维度或本地维度 type / lifecycle）。 */
  groupBy: ConceptGroupBy | "type" | "lifecycle";
}

const INITIAL_MEMORY: ConceptViewMemory = {
  groupPage: 1,
  openGroupKey: null,
  openGroupPage: 1,
  groupBy: "domain",
};

let memory: ConceptViewMemory = { ...INITIAL_MEMORY };

export function readConceptViewMemory(): ConceptViewMemory {
  return { ...memory };
}

export function writeConceptViewMemory(patch: Partial<ConceptViewMemory>): void {
  const groupBy =
    patch.groupBy !== undefined &&
    (patch.groupBy === "domain" ||
      patch.groupBy === "dir" ||
      patch.groupBy === "file" ||
      isConceptOverviewLocalGroupBy(patch.groupBy))
      ? patch.groupBy
      : memory.groupBy;
  memory = {
    groupPage: patch.groupPage ?? memory.groupPage,
    openGroupKey: patch.openGroupKey !== undefined ? patch.openGroupKey : memory.openGroupKey,
    openGroupPage: patch.openGroupPage ?? memory.openGroupPage,
    groupBy,
  };
}

export function resetConceptViewMemory(): void {
  memory = { ...INITIAL_MEMORY };
}
