import type { PendingConcept } from "@cheeses/shared";
import type { RuntimeDocument } from "./read-model.js";

/**
 * 候选概念内存镜像 + SQLite 投影写入辅助（从 `sqlite-store.ts` 拆出，保持既有调用与行为完全一致）。
 */
interface PendingProjectionEnginePort {
  replacePendingAll(items: readonly PendingConcept[]): void;
  listAllPendingRows(): PendingConcept[];
  upsertPending(item: PendingConcept): void;
  deletePending(pendingKey: string): void;
}

export interface PendingProjectionHost {
  readonly documentsById: ReadonlyMap<string, RuntimeDocument>;
  readonly pendingConcepts: Map<string, PendingConcept>;
  readonly engine: PendingProjectionEnginePort;
}

export function withDerivedPendingOwner(
  documentsById: ReadonlyMap<string, RuntimeDocument>,
  item: PendingConcept,
): PendingConcept {
  if (item.owner_user_id !== undefined) return item;
  const docId = item.evidence[0]?.document_id;
  const owner = docId ? (documentsById.get(docId)?.document.author_user_id ?? null) : null;
  return { ...item, owner_user_id: owner };
}

export function replacePendingProjection(
  host: PendingProjectionHost,
  items: readonly PendingConcept[],
): void {
  host.engine.replacePendingAll(
    items.map((item) => withDerivedPendingOwner(host.documentsById, item)),
  );
  host.pendingConcepts.clear();
  for (const pending of host.engine.listAllPendingRows()) {
    host.pendingConcepts.set(pending.pending_key, pending);
  }
}

export function upsertPendingProjection(host: PendingProjectionHost, item: PendingConcept): void {
  const resolved = withDerivedPendingOwner(host.documentsById, item);
  host.engine.upsertPending(resolved);
  host.pendingConcepts.set(resolved.pending_key, resolved);
}

export function removePendingProjection(host: PendingProjectionHost, pendingKey: string): void {
  host.engine.deletePending(pendingKey);
  host.pendingConcepts.delete(pendingKey);
}
