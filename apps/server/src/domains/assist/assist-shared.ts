import {
  type Concept,
  type DedupeRef,
  isCertifiedValidConcept,
  normalizeTerm,
} from "@cheeses/shared";
import { type ActorFilter, canActorSeeAuthor } from "../../core/member-source-dirs.js";
import { resolveConceptEffectiveDomainIds } from "../../core/read-model-projections.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { OrgDirectory } from "./org-directory.js";

/**
 * v3.0 M23 去重 / 建图扫描共享只读辅助：端点实体资格、Ref 投影与作者目录标签。
 * 全部函数零写副作用（Rule 3：assist 域物理禁写），仅消费 ReadModelStore 只读面。
 */

/** 去重与建图共同的概念资格：已认证 + 格式有效 + 生命周期 active（retired/invalid 一律跳过）。 */
export function isEligibleConcept(concept: Concept): boolean {
  return isCertifiedValidConcept(concept) && concept.lifecycle === "active";
}

/** 概念展示域 ID 集合的域名词解析（ontology.yaml#domains 单源）。 */
export function domainNamesOf(store: ReadModelStore, domainIds: readonly string[]): string[] {
  if (domainIds.length === 0) return [];
  const idSet = new Set(domainIds);
  return store
    .getOntology()
    .domains.filter((domain) => idSet.has(domain.id))
    .map((domain) => domain.name);
}

/** pending 候选的建议知识域（ADR-095：读取时由可见来源文档 resolved_domain_ids 并集推导）。 */
export function pendingDomainIds(
  store: ReadModelStore,
  evidenceDocIds: readonly string[],
): string[] {
  const ids = new Set<string>();
  for (const docId of evidenceDocIds) {
    for (const id of store.getDocumentById(docId)?.resolved_domain_ids ?? []) {
      ids.add(id);
    }
  }
  return [...ids];
}

/** 按 ADR-094 脱敏文档路径：仅本人或 Owner 可见真实路径，他人私有文档置空。 */
function visibleDocRelativePath(
  store: ReadModelStore,
  documentId: string,
  fallbackPath: string,
  actor?: ActorFilter,
): string {
  const doc = store.getDocumentById(documentId);
  if (!doc) return actor ? "" : fallbackPath;
  return canActorSeeAuthor(actor, doc.document.author_user_id) ? doc.document.relative_path : "";
}

/** 概念端点 Ref 投影（作者目录标签经 org 只读目录消歧；域展示用有效域成员口径）。 */
export function conceptRefOf(
  store: ReadModelStore,
  directory: OrgDirectory,
  concept: Concept,
  actor?: ActorFilter,
): DedupeRef {
  const effectiveDomainIds = resolveConceptEffectiveDomainIds(concept, store.getOntology().domains);
  return {
    ref_kind: "concept",
    ref_id: concept.id,
    name: concept.name,
    domain_ids: effectiveDomainIds,
    domain_names: domainNamesOf(store, effectiveDomainIds),
    aliases: [...concept.aliases],
    summary: concept.summary,
    owner_user_id: concept.created_by_user_id ?? null,
    author_label: directory.displayLabelOf(concept.created_by_user_id),
    evidence_count: concept.evidence.length,
    evidence_preview: concept.evidence.slice(0, 3).map((ev) => ({
      document_id: ev.document_id,
      relative_path: visibleDocRelativePath(store, ev.document_id, ev.relative_path, actor),
      locator: ev.locator,
      excerpt: ev.excerpt,
    })),
  };
}

/** 名称（含别名）→ 规范词集合（归并吸收判断与共现统计共用同一规范化口径）。 */
export function normalizedTermSet(name: string, aliases: readonly string[]): Set<string> {
  const terms = new Set<string>();
  for (const term of [name, ...aliases]) {
    const normalized = normalizeTerm(term);
    if (normalized.length > 0) terms.add(normalized);
  }
  return terms;
}
