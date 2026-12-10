import type { Evidence } from "@cheeses/shared";
import type { ReadModelStore, RuntimeDocument } from "./read-model.js";

/**
 * 证据路径随源文档移动保鲜（#76）：证据以 `document_id` 为身份，`relative_path` 只是写入
 * 当时的路径快照。源文档同哈希移动 / 改名后 UUID 不变而路径变更，快照若不回写，卡片显示、
 * 确认落盘与隔离判定会持续读到已不存在的旧路径。
 */

/**
 * 把一条证据的路径快照对齐到活文档现路径；活文档不存在（证据成孤儿）或路径未变时原样返回。
 */
export function alignEvidencePathToLiveDoc(
  evidence: Evidence,
  documentsById: ReadonlyMap<string, RuntimeDocument>,
): Evidence {
  const livePath = documentsById.get(evidence.document_id)?.document.relative_path;
  return livePath !== undefined && livePath !== evidence.relative_path
    ? { ...evidence, relative_path: livePath }
    : evidence;
}

function alignAll(evidence: readonly Evidence[], store: ReadModelStore): Evidence[] | null {
  const next = evidence.map((ev) => alignEvidencePathToLiveDoc(ev, store.documentsById));
  return next.some((ev, index) => ev !== evidence[index]) ? next : null;
}

/**
 * 派生层证据路径对账（每轮扫描同步文档后调用）：把仍可解析到活文档、但路径快照已过期的
 * 候选与候选关系证据回写成现路径，覆盖扫盘 / watcher / 启动全部入口并治愈存量旧快照。
 * 仅路径确实变化的行才写（零变化零写放大）；`content_hash`、`locator`、`excerpt` 与发现
 * 时间一律不动。返回回写行数。
 */
export function realignPendingEvidencePaths(store: ReadModelStore): number {
  let changed = 0;
  for (const pending of store.pendingConcepts.values()) {
    const next = alignAll(pending.evidence, store);
    if (next) {
      store.updatePendingEvidence(pending.pending_key, next);
      changed += 1;
    }
  }
  for (const relation of store.listPendingRelations()) {
    const next = alignAll(relation.evidence, store);
    if (next) {
      store.updatePendingRelationEvidence(relation.pending_rel_id, next);
      changed += 1;
    }
  }
  return changed;
}
