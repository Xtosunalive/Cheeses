import { DEFAULT_DOMAIN_ID, type Domain, type Evidence } from "@cheeses/shared";
import { type ActorFilter, canActorSeeAuthor } from "./member-source-dirs.js";
import type { RuntimeDocument } from "./read-model.js";

/**
 * 候选建议知识域读取时推导（v2.0 `M17` 增补，`ADR-095` ① / 契约 06 §5.5.6）。
 *
 * 候选自身不携带知识域（原恒空的 `pending_concepts.suggested_domain_id` 落库列已退役）；
 * 建议域 = 候选**可见**来源文档的 `resolved_domain_ids` 并集，去默认域、按
 * `ontology.yaml#domains` 注册序去重排序。
 * - 纯函数零 I/O 零缓存：文档域解析真身在 `domains/ontology/domain-resolution.ts`，本模块
 *   只做「借用到候选」的集合运算，知识域规则（`match_tags` 等）变更后建议自动跟随；
 * - 不经模型输出（守 `VAL-08`）、不写回真身；空数组即「未归域」；
 * - 作者可见性沿用 `canActorSeeAuthor`（`ADR-094`）：他人私有文档不参与推导，读侧分组与
 *   确认落盘同一函数同一口径。
 */
export interface DomainSuggestionSource {
  readonly documentsById: ReadonlyMap<string, RuntimeDocument>;
  getOntology(): { readonly domains: readonly Domain[] };
}

export function resolveSuggestedDomainIds(
  source: DomainSuggestionSource,
  evidence: readonly Evidence[],
  actor?: ActorFilter,
): string[] {
  const ontology = source.getOntology();
  const hit = new Set<string>();
  for (const ev of evidence) {
    const doc = source.documentsById.get(ev.document_id);
    if (!doc?.resolved_domain_ids?.length) continue;
    if (actor && !canActorSeeAuthor(actor, doc.document.author_user_id)) continue;
    for (const domainId of doc.resolved_domain_ids) {
      hit.add(domainId);
    }
  }
  // 仅保留当前本体仍注册的域（域已删除则不再建议），并按注册序输出
  return ontology.domains
    .filter((domain) => domain.id !== DEFAULT_DOMAIN_ID && hit.has(domain.id))
    .map((domain) => domain.id);
}

/**
 * 未显式指定知识域的确认落盘采用的 `domain_ids`（`ADR-095` ④）：单个首个建议域
 * （与「建议归入：<域名>」组头一致），无建议落默认域。批量确认与候选关系联动确认共用。
 */
export function suggestedDomainIdsForConfirm(
  source: DomainSuggestionSource,
  evidence: readonly Evidence[],
  actor?: ActorFilter,
): string[] {
  const first = resolveSuggestedDomainIds(source, evidence, actor)[0];
  return [first ?? DEFAULT_DOMAIN_ID];
}
