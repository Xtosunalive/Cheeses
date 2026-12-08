import {
  type DiscoveryJobDocError,
  type DocumentListItem,
  type DocumentTreeNode,
  type DocumentsTreeQuery,
  type DocumentsTreeResponse,
  isCertifiedValidConcept,
  normalizeTerm,
} from "@cheeses/shared";
import {
  findMatchingIgnorePathPrefix,
  isBlacklistedRelPath,
  isPendingEvidenceQuarantined,
} from "../../core/ignore-paths.js";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import type { DiscovererPort } from "../discovery/index.js";
import { listValidCertifiedConcepts } from "./scanner.js";

/**
 * `GET /api/documents/tree` read projection（契约 07 §2.2，M5 ADR-039）：
 * - `文档源 → 目录 → .md` 三层钻取树保持全库结构（随 `include_blacklisted` 纳入/排除黑名单子树）；
 * - `items` 同构汇总表承接 `dir_path`（仅该目录直接下层文档）、`drifted_only`、`q` 过滤；
 * - 默认排除黑名单文档；`include_blacklisted=true` 时纳入并带黑名单标记
 *   （目录节点 `blacklisted` = 目录前缀命中任一 ignore_path，文件节点按文档投影标记）；
 * - `total` / `drifted_count` 只统计未拉黑文档（拉黑冻结期不参与计数，AC-R1-05）。
 */

function isTrueFlag(
  value: DocumentsTreeQuery["drifted_only"] | DocumentsTreeQuery["include_blacklisted"],
): boolean {
  return value === true || value === "true";
}

/** Normalizes a `dir_path` query value into clean POSIX form without leading/trailing slashes. */
function normalizeDirPath(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .trim()
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
}

export function buildDocumentTree(
  docs: readonly RuntimeDocument[],
  ignorePaths: readonly { source_root?: string; path_prefix: string }[],
  discoveryErrors?: ReadonlyMap<string, DiscoveryJobDocError>,
): DocumentTreeNode[] {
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
    const docError = discoveryErrors?.get(doc.id);
    cursor.files.push({
      name: fileName,
      path: doc.relative_path,
      kind: "file",
      document_id: doc.id,
      status: doc.status,
      ...(doc.excluded_by_blacklist ? { blacklisted: true } : {}),
      ...(runtimeDoc.pii_tagged ? { pii_tagged: true } : {}),
      ...(runtimeDoc.pii_tagged && runtimeDoc.pii_hit_summary
        ? { pii_hit_summary: runtimeDoc.pii_hit_summary }
        : {}),
      ...(docError ? { discovery_error: docError.reason } : {}),
    });
  }

  const finalize = (dir: MutableDirNode): DocumentTreeNode[] => {
    const dirNodes: DocumentTreeNode[] = [...dir.dirs.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((sub) => {
        // 目录节点黑名单标记：返回实际命中的规则前缀（支持嵌套子目录精准移出，避免 404）。
        const matchedRulePrefix = findMatchingIgnorePathPrefix(`${sub.path}/x`, ignorePaths);
        return {
          name: sub.name,
          path: sub.path,
          kind: "dir" as const,
          ...(matchedRulePrefix
            ? { blacklisted: true, blacklist_rule_prefix: matchedRulePrefix }
            : {}),
          children: finalize(sub),
        };
      });

    const fileNodes = [...dir.files].sort((a, b) => a.name.localeCompare(b.name));
    return [...dirNodes, ...fileNodes];
  };

  return finalize(root);
}

export function buildDocumentListItems(
  store: ReadModelStore,
  discoverer: DiscovererPort,
  docs: readonly RuntimeDocument[],
  ignorePaths: readonly { source_root?: string; path_prefix: string }[],
  actor?: ActorFilter,
  discoveryErrors?: ReadonlyMap<string, DiscoveryJobDocError>,
): DocumentListItem[] {
  // Build per-document certified concept & pending concept sets
  const certifiedByDocId = new Map<string, Set<string>>();
  for (const rec of store.conceptsById.values()) {
    if (!isCertifiedValidConcept(rec.concept)) {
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

  const resolveDoc = (docId: string) => store.getDocumentById(docId)?.document;
  const pendingByDocId = new Map<string, Set<string>>();
  for (const pending of store.listPendingConcepts(actor)) {
    // ADR-071 ②：已排除目录候选与列表 pending_count 同口径隔离（含移入黑名单文档，取消排除即恢复）。
    if (isPendingEvidenceQuarantined(pending.evidence, ignorePaths, resolveDoc)) {
      continue;
    }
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

  return docs.map((runtimeDoc) => {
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

    const docError = discoveryErrors?.get(doc.id);
    return {
      ...doc,
      // 契约 07 §2.2：附文档逻辑归属域列表（ADR-049 计算态，enricher 未算出时省略）。
      ...(runtimeDoc.resolved_domain_ids !== undefined
        ? { resolved_domain_ids: [...runtimeDoc.resolved_domain_ids] }
        : {}),
      ...(runtimeDoc.pii_tagged ? { pii_tagged: true } : {}),
      ...(runtimeDoc.pii_tagged && runtimeDoc.pii_hit_summary
        ? { pii_hit_summary: runtimeDoc.pii_hit_summary }
        : {}),
      ...(docError
        ? { discovery_error: docError.reason, discovery_error_at: docError.failed_at }
        : {}),
      concepts_count: certifiedSet.size,
      pending_count: pendingSet.size,
    };
  });
}

export function documentsTreeProjection(
  store: ReadModelStore,
  discoverer: DiscovererPort,
  query?: DocumentsTreeQuery,
  actor?: ActorFilter,
): DocumentsTreeResponse {
  const driftedOnly = isTrueFlag(query?.drifted_only);
  const includeBlacklisted = isTrueFlag(query?.include_blacklisted);
  const dirPath = query?.dir_path ? normalizeDirPath(query.dir_path) : undefined;
  const qTerm = query?.q ? normalizeTerm(query.q) : "";

  const ignorePaths = store.getOntology().ignore_paths;
  const allDocs = store.listDocuments({ actor });

  // 口径红线（AC-R1-05）：拉黑冻结期文档不参与 total / drifted_count 计数，
  // 且实时叠加 ignore_paths 前缀判定，杜绝 addIgnorePath 与 rebuildFromDisk 窗口期内的闪现。
  const activeDocs = allDocs.filter(
    (d) =>
      !d.document.excluded_by_blacklist &&
      !isBlacklistedRelPath(d.document.relative_path, ignorePaths),
  );
  const total = activeDocs.length;
  const driftedCount = activeDocs.filter((d) => d.document.status === "drifted").length;

  const visibleDocs = includeBlacklisted ? allDocs : activeDocs;

  const filteredDocs = visibleDocs.filter((runtimeDoc) => {
    if (driftedOnly && runtimeDoc.document.status !== "drifted") {
      return false;
    }
    if (dirPath !== undefined) {
      const lastSlash = runtimeDoc.document.relative_path.lastIndexOf("/");
      const parentDir =
        lastSlash === -1 ? "" : runtimeDoc.document.relative_path.slice(0, lastSlash);
      if (parentDir !== dirPath) {
        return false;
      }
    }
    if (qTerm) {
      const hay = normalizeTerm(
        `${runtimeDoc.document.title} ${runtimeDoc.document.relative_path}`,
      );
      if (!hay.includes(qTerm)) {
        return false;
      }
    }
    return true;
  });

  const discoveryErrors = store.listUnresolvedDiscoveryErrors?.() ?? new Map();
  const items = buildDocumentListItems(
    store,
    discoverer,
    filteredDocs,
    ignorePaths,
    actor,
    discoveryErrors,
  );

  // 三层树始终呈现全库导航结构（仅随 include_blacklisted 纳入/排除黑名单子树），
  // dir_path / drifted_only / q 只作用于右侧同构汇总表 items。
  const tree = buildDocumentTree(visibleDocs, ignorePaths, discoveryErrors);

  return {
    tree,
    items,
    total,
    drifted_count: driftedCount,
  };
}
