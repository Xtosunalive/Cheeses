import { stripIgnorePathSlashes } from "../../core/ignore-paths.js";
import { projectConceptMcpAccessible, projectDocumentAiBatchAllowed } from "../../core/policy.js";
import type { ProjectionEnricher, ReadModelStore } from "../../core/read-model.js";
import { extractSourceTags } from "../../core/source-tags.js";
import { listDocumentLinkedConcepts, resolveDocumentDomains } from "./domain-resolution.js";

type DocumentPiiInspector = (text: string) => {
  readonly enabled: boolean;
  readonly pii_tagged: boolean;
  readonly pii_hit_summary: string;
};

/**
 * 投影 enricher 工厂（组合根 `createApp` 注册到 `store.setProjectionEnricher`；从
 * domain-service.ts 拆出保持宿主 ≤400 行，AGENTS §3）：闭包每次现读 `store.getOntology()`
 * 最新本体与生效态访问策略（绝不缓存快照），对每条 document/concept 运行
 * domain-resolution（纯语义）与 core/policy（唯一授权裁决）补齐
 * `resolved_domain_ids / ai_batch_allowed / mcp_accessible / source_tags`，并按 ADR-056
 * 在隐私保护开启时自动附加系统级只读 `pii_tagged`（关闭时保留已有标记）。
 */
export function createOntologyProjectionEnricher(
  store: ReadModelStore,
  piiInspector?: DocumentPiiInspector,
): ProjectionEnricher {
  const collectConceptTagsForDocument = (docId: string): string[] => {
    const tags = new Set<string>();
    for (const record of store.conceptsById.values()) {
      if (
        record.concept.lifecycle !== "active" ||
        record.concept.format_status !== "valid" ||
        !record.concept.evidence.some((ev) => ev.document_id === docId)
      ) {
        continue;
      }
      for (const tag of record.concept.tags) {
        const cleaned = tag.trim();
        if (cleaned.length > 0) {
          tags.add(cleaned);
        }
      }
    }
    return [...tags];
  };

  const collectLinkedConceptRefsForDocument = (docId: string) => {
    return listDocumentLinkedConcepts(
      [...store.conceptsById.values()].map((record) => record.concept),
      docId,
    );
  };

  return (input) => {
    // 每次调用现读最新本体与生效态策略（域/策略 CRUD 同事务内即为新快照，零过期缓存）
    const ontology = store.getOntology();
    const { access_policy } = store.getAccessPolicyState();
    if (input.concept) {
      return {
        mcp_accessible: projectConceptMcpAccessible({
          conceptId: input.concept.id,
          domainIds: input.concept.domain_ids,
          accessPolicy: access_policy,
        }),
      };
    }
    if (input.document) {
      const doc = input.document;
      // 优先使用本次写路径直接传入的 contentMarkdown（重建清空 documentsById / 首次扫盘
      // 均可一次算出准确 source_tags 与 match_tags 域归属，避免 rebuild-index 丢归属投影）。
      const runtime = store.documentsById.get(doc.id);
      const freshContent =
        input.contentMarkdown !== undefined
          ? input.contentMarkdown
          : runtime && runtime.document.content_hash === doc.content_hash
            ? runtime.content_markdown
            : undefined;
      const docTags =
        freshContent !== undefined ? extractSourceTags(freshContent) : (runtime?.source_tags ?? []);
      const resolution = resolveDocumentDomains({
        document: doc,
        docTags,
        conceptTags: collectConceptTagsForDocument(doc.id),
        linkedConcepts: collectLinkedConceptRefsForDocument(doc.id),
        domains: ontology.domains,
      });

      let piiTagged = input.previousPiiTagged ?? runtime?.pii_tagged ?? false;
      let piiHitSummary = input.previousPiiHitSummary ?? runtime?.pii_hit_summary ?? "";
      if (piiInspector && !doc.excluded_by_blacklist && freshContent !== undefined) {
        const inspected = piiInspector(freshContent);
        if (inspected.enabled) {
          piiTagged = inspected.pii_tagged;
          piiHitSummary = inspected.pii_hit_summary;
        }
      }

      return {
        resolved_domain_ids: resolution.resolved_domain_ids,
        ai_batch_allowed: projectDocumentAiBatchAllowed({
          documentId: doc.id,
          relativePath: doc.relative_path,
          accessPolicy: access_policy,
          ignorePathPrefixes: ontology.ignore_paths.map((entry) =>
            stripIgnorePathSlashes(entry.path_prefix),
          ),
        }),
        source_tags: docTags,
        pii_tagged: piiTagged,
        pii_hit_summary: piiHitSummary,
      };
    }
    return {};
  };
}
