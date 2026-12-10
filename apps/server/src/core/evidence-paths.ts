import type { Evidence } from "@cheeses/shared";
import type { ReadModelStore, RuntimeDocument } from "./read-model.js";

/**
 * 证据路径随源文档移动保鲜（#76）：证据以 `document_id` 为身份，`relative_path` 只是写入
 * 当时的路径快照。源文档同哈希移动 / 改名后 UUID 不变而路径变更，快照若不回写，卡片显示、
 * 确认落盘与隔离判定会持续读到已不存在的旧路径。
 *
 * 两条纪律：
 * - 写入时对齐：证据进入长期存储（候选 / 概念页真身）时一律按活文档现路径落盘；
 * - 扫描对账：每轮扫描同步文档后，把仍可解析到活文档的过期快照回写成现路径
 *   （候选与候选关系见本模块，概念页真身见 `concept-evidence-paths.ts`）。
 */

type EvidenceSource = Pick<ReadModelStore, "documentsById">;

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

/** 对齐一组证据；没有任何路径变化时返回 null（调用方据此做到零变化零写）。 */
function alignAll(evidence: readonly Evidence[], source: EvidenceSource): Evidence[] | null {
  const next = evidence.map((ev) => alignEvidencePathToLiveDoc(ev, source.documentsById));
  return next.some((ev, index) => ev !== evidence[index]) ? next : null;
}

/** 写入点用：把一组证据对齐到活文档现路径（恒返回可变数组）。 */
export function alignEvidencePaths(
  evidence: readonly Evidence[],
  source: EvidenceSource,
): Evidence[] {
  return alignAll(evidence, source) ?? [...evidence];
}

/** 对账用：是否存在仍可解析到活文档、但路径快照已过期的证据。 */
export function hasStaleEvidencePath(
  evidence: readonly Evidence[],
  source: EvidenceSource,
): boolean {
  return alignAll(evidence, source) !== null;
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
