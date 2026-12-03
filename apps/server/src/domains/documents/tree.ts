import type {
  DocumentListItem,
  DocumentTreeNode,
  ListDocumentsQuery,
  ListDocumentsResponse,
} from "@cheeses/shared";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import type { DiscovererPort } from "../discovery/types.js";
import { listValidCertifiedConcepts } from "./scanner.js";

/**
 * Read-only document library projections: the `文档源 → 目录 → .md` three-layer tree
 * (contract 07 §2.2) and the per-document summary list with certified/pending counts.
 */

export function buildDocumentTree(docs: readonly RuntimeDocument[]): DocumentTreeNode[] {
  interface MutableDirNode {
    name: string;
    path: string;
    dirs: Map<string, MutableDirNode>;
    files: DocumentTreeNode[];
  }

  const root: MutableDirNode = {
    name: "",
    path: "",
    dirs: new Map(),
    files: [],
  };

  for (const runtimeDoc of docs) {
    const doc = runtimeDoc.document;
    const segments = doc.relative_path.split("/").filter((s) => s.length > 0);
    if (segments.length === 0) {
      continue;
    }

    let cursor = root;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i]!;
      let childDir = cursor.dirs.get(seg);
      if (!childDir) {
        const dirPath = cursor.path ? `${cursor.path}/${seg}` : seg;
        childDir = {
          name: seg,
          path: dirPath,
          dirs: new Map(),
          files: [],
        };
        cursor.dirs.set(seg, childDir);
      }
      cursor = childDir;
    }

    const fileName = segments[segments.length - 1]!;
    cursor.files.push({
      name: fileName,
      path: doc.relative_path,
      kind: "file",
      document_id: doc.id,
      status: doc.status,
    });
  }

  const finalize = (dir: MutableDirNode): DocumentTreeNode[] => {
    const dirNodes: DocumentTreeNode[] = [...dir.dirs.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((sub) => ({
        name: sub.name,
        path: sub.path,
        kind: "dir" as const,
        children: finalize(sub),
      }));

    const fileNodes = [...dir.files].sort((a, b) => a.name.localeCompare(b.name));
    return [...dirNodes, ...fileNodes];
  };

  return finalize(root);
}

export function listDocumentsProjection(
  store: ReadModelStore,
  discoverer: DiscovererPort,
  query?: ListDocumentsQuery,
): ListDocumentsResponse {
  const driftedOnly = query?.drifted_only === true || query?.drifted_only === "true";
  const allDocs = store.listDocuments();
  const driftedCount = allDocs.filter((d) => d.document.status === "drifted").length;

  const filteredDocs = store.listDocuments({
    drifted_only: driftedOnly,
    q: query?.q,
  });

  // Build per-document certified concept & pending concept sets
  const certifiedByDocId = new Map<string, Set<string>>();
  for (const rec of store.conceptsById.values()) {
    if (rec.concept.certification !== "certified" || rec.concept.format_status !== "valid") {
      continue;
    }
    for (const ev of rec.concept.evidence) {
      let set = certifiedByDocId.get(ev.document_id);
      if (!set) {
        set = new Set<string>();
        certifiedByDocId.set(ev.document_id, set);
      }
      set.add(rec.concept.id);
    }
  }

  const pendingByDocId = new Map<string, Set<string>>();
  for (const pending of store.pendingConcepts.values()) {
    for (const ev of pending.evidence) {
      let set = pendingByDocId.get(ev.document_id);
      if (!set) {
        set = new Set<string>();
        pendingByDocId.set(ev.document_id, set);
      }
      set.add(pending.pending_key);
    }
  }

  const certifiedConcepts = listValidCertifiedConcepts(store);
  const decisions = store.getDecisions();

  const items: DocumentListItem[] = filteredDocs.map((runtimeDoc) => {
    const doc = runtimeDoc.document;
    const certifiedSet = new Set<string>(certifiedByDocId.get(doc.id) ?? []);
    const pendingSet = new Set<string>(pendingByDocId.get(doc.id) ?? []);

    if (runtimeDoc.content_markdown !== undefined && runtimeDoc.wikilinks.length > 0) {
      const discovered = discoverer
        .discover({
          documents: [{ document: doc, content_markdown: runtimeDoc.content_markdown }],
          certifiedConcepts,
          decisions,
        })
        .documents.get(doc.id);
      if (discovered) {
        for (const mention of discovered.mentioned_concepts) {
          if (mention.kind === "certified" && mention.id) {
            certifiedSet.add(mention.id);
          } else if (mention.kind === "pending" && mention.pending_key) {
            pendingSet.add(mention.pending_key);
          }
        }
      }
    }

    return {
      ...doc,
      concepts_count: certifiedSet.size,
      pending_count: pendingSet.size,
    };
  });

  const tree = buildDocumentTree(filteredDocs);

  return {
    items,
    tree,
    total: allDocs.length,
    drifted_count: driftedCount,
  };
}
