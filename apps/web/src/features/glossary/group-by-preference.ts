import type { ConceptGroupBy } from "@cheeses/shared";
import {
  type ConceptOverviewGroupBy,
  isConceptOverviewLocalGroupBy,
} from "./concept-overview-layout";

/**
 * 分组视角的浏览器本地偏好（v3.5 M32 / ADR-110 ②）：只记录用户手动选择过的视角，
 * 自动兜底值不写入——「未手选才兜底」在刷新后依然成立。跨作用域、跨库共用一份。
 */
const STORAGE_KEY = "cheeses.glossary.groupBy";

const SERVER_GROUP_BYS: ReadonlyArray<ConceptGroupBy> = ["domain", "dir", "file"];

function isConceptOverviewGroupBy(value: string): value is ConceptOverviewGroupBy {
  return (
    (SERVER_GROUP_BYS as readonly string[]).includes(value) || isConceptOverviewLocalGroupBy(value)
  );
}

/** 读取手动选择过的分组视角；无记忆、非法值或存储不可用时返回 null。 */
export function readGroupByPreference(): ConceptOverviewGroupBy | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw && isConceptOverviewGroupBy(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function writeGroupByPreference(value: ConceptOverviewGroupBy): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, value);
  } catch {
    // 存储不可用时静默降级：本次会话内仍然生效
  }
}
