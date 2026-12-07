import { CheesesError, type DomainAssetsTreeResponse } from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { DiscovererPort } from "../discovery/index.js";
import { buildDocumentListItems, buildDocumentTree } from "./tree.js";

/**
 * `GET /api/domains/:id/assets-tree`（ADR-090 / ADR-094）：
 * - 返回指定知识域的剪枝关联资产目录树（仅包含该域且当前登录者可见的文档）；
 * - 非 Owner 仅见本人归属文档，`total` 与目录树 0 泄露他人材料。
 */
export function getDomainAssetsTreeCore(
  store: ReadModelStore,
  discoverer: DiscovererPort,
  domainId: string,
  actor?: ActorFilter,
): DomainAssetsTreeResponse {
  const ontology = store.getOntology();
  const domainExists = ontology.domains.some((d) => d.id === domainId);
  if (!domainExists) {
    throw new CheesesError(404, "NOT_FOUND", "未找到对应的知识域，请刷新后重试。");
  }

  const ignorePaths = ontology.ignore_paths;
  const visibleDocs = store
    .listDocuments({ actor })
    .filter(
      (d) =>
        !d.document.excluded_by_blacklist &&
        !isBlacklistedRelPath(d.document.relative_path, ignorePaths) &&
        (d.resolved_domain_ids ?? []).includes(domainId),
    );

  const tree = buildDocumentTree(visibleDocs, ignorePaths);
  const items = buildDocumentListItems(store, discoverer, visibleDocs, ignorePaths, actor);

  return {
    domain_id: domainId,
    tree,
    items,
    total: visibleDocs.length,
  };
}
