import type { Evidence, EvidenceDocumentGroup, EvidenceWithStatus } from "@cheeses/shared";
import { type ActorFilter, canActorSeeAuthor } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * 概念/候选出处证据富集与作者隔离脱敏（ADR-094）：
 * - 本人或 `Owner`：`can_open_source: true`，保留 `relative_path` 与 `document_title`；
 * - 他人私有材料或无主材料：`can_open_source: false`，`relative_path: ""` 脱敏不暴露路径，
 *   保留 `document_title` 与确认摘录 `excerpt`。
 */
export function enrichConceptEvidence(
  store: ReadModelStore,
  evidence: readonly Evidence[],
  actor?: ActorFilter,
): EvidenceWithStatus[] {
  return evidence.map((ev) => {
    const runtimeDoc = store.getDocumentById(ev.document_id);
    if (!runtimeDoc) {
      return {
        ...ev,
        source_exists: false,
        can_open_source: false,
      };
    }
    const canOpen = canActorSeeAuthor(actor, runtimeDoc.document.author_user_id);
    return {
      ...ev,
      relative_path: canOpen ? runtimeDoc.document.relative_path : "",
      document_title: runtimeDoc.document.title,
      can_open_source: canOpen,
      source_exists: true,
      source_status: runtimeDoc.document.status,
    };
  });
}

export function groupEvidenceByDocument(
  evidence: readonly EvidenceWithStatus[],
): EvidenceDocumentGroup[] {
  const parseLine = (locator: string): number => {
    const match = /^L?(\d+)$/i.exec(locator.trim());
    return match?.[1] ? Number.parseInt(match[1], 10) : Number.MAX_SAFE_INTEGER;
  };
  const byDoc = new Map<string, EvidenceDocumentGroup>();
  for (const ev of evidence) {
    let group = byDoc.get(ev.document_id);
    if (!group) {
      group = {
        document_id: ev.document_id,
        relative_path: ev.relative_path,
        ...(ev.document_title !== undefined ? { document_title: ev.document_title } : {}),
        ...(ev.can_open_source !== undefined ? { can_open_source: ev.can_open_source } : {}),
        source_exists: ev.source_exists,
        ...(ev.source_status ? { source_status: ev.source_status } : {}),
        items: [],
      };
      byDoc.set(ev.document_id, group);
    }
    group.items.push(ev);
  }
  const groups = [...byDoc.values()];
  for (const group of groups) {
    group.items.sort((a, b) => parseLine(a.locator) - parseLine(b.locator));
  }
  groups.sort((a, b) =>
    (a.relative_path || a.document_title || a.document_id).localeCompare(
      b.relative_path || b.document_title || b.document_id,
      "zh-CN",
    ),
  );
  return groups;
}
