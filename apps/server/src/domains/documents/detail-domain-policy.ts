import {
  type AccessPolicy,
  type AiPolicyDecision,
  type Concept,
  DEFAULT_DOMAIN_ID,
  type DocumentResolvedDomain,
  type Domain,
  type IgnorePathEntry,
  type SourceDocument,
} from "@cheeses/shared";
import { stripIgnorePathSlashes } from "../../core/ignore-paths.js";
import { evaluatePolicy } from "../../core/policy.js";
import { extractSourceTags } from "../../core/source-tags.js";
import { listDocumentLinkedConcepts, resolveDocumentDomains } from "../ontology/index.js";

/** 该文关联（active + valid）概念 tags 并集（match_tags 命中数据源，零缓存现取）。 */
export function collectDocumentConceptTags(concepts: Iterable<Concept>, docId: string): string[] {
  const tags = new Set<string>();
  for (const concept of concepts) {
    if (
      concept.lifecycle !== "active" ||
      concept.format_status !== "valid" ||
      !concept.evidence.some((ev) => ev.document_id === docId)
    ) {
      continue;
    }
    for (const tag of concept.tags) {
      const cleaned = tag.trim();
      if (cleaned.length > 0) {
        tags.add(cleaned);
      }
    }
  }
  return [...tags];
}

export interface ResolveDocumentDetailDomainAndPolicyInput {
  readonly document: SourceDocument;
  readonly contentMarkdown: string;
  readonly concepts: readonly Concept[];
  readonly domains: readonly Domain[];
  readonly accessPolicy: AccessPolicy;
  readonly ignorePaths: readonly IgnorePathEntry[];
}

export interface DocumentDetailDomainAndPolicyResult {
  readonly resolvedDomains: DocumentResolvedDomain[];
  readonly aiPolicyDecision: AiPolicyDecision;
}

/**
 * 纯函数：实时解析单篇文档的「所属知识域」与「前台 AI 发现」保守策略预告（ADR-073）。
 * 零数据库、零扫描、零缓存依赖。
 */
export function resolveDocumentDetailDomainAndPolicy(
  input: ResolveDocumentDetailDomainAndPolicyInput,
): DocumentDetailDomainAndPolicyResult {
  const { document, contentMarkdown, concepts, domains, accessPolicy, ignorePaths } = input;
  const linkedConcepts = listDocumentLinkedConcepts(concepts, document.id);
  const resolution = resolveDocumentDomains({
    document,
    docTags: extractSourceTags(contentMarkdown),
    conceptTags: collectDocumentConceptTags(concepts, document.id),
    linkedConcepts,
    domains,
  });
  const domainById = new Map(domains.map((domain) => [domain.id, domain]));
  const resolvedDomains: DocumentResolvedDomain[] = resolution.domain_hits.flatMap((hit) => {
    const domain = domainById.get(hit.domain_id);
    if (!domain) {
      return [];
    }
    return [
      {
        id: domain.id,
        name: domain.name,
        color: domain.color,
        is_default: domain.id === DEFAULT_DOMAIN_ID,
        reasons: hit.reasons.map((reason) => ({ ...reason })),
      },
    ];
  });

  // 前台单篇「AI 发现」策略预告统一取云端口径（ai.interactive × cloud_api）：
  // 本机回环模型在真实触发时会经 evaluatePolicy 免白名单直通，此处按最保守口径预告。
  const aiPolicy = evaluatePolicy(
    { kind: "local_owner" },
    "ai.interactive",
    {
      kind: "document",
      document_id: document.id,
      relative_path: document.relative_path,
    },
    "cloud_api",
    {
      access_policy: accessPolicy,
      ignore_path_prefixes: ignorePaths.map((entry) => stripIgnorePathSlashes(entry.path_prefix)),
    },
  );

  return {
    resolvedDomains,
    aiPolicyDecision: { decision: aiPolicy.decision, reasons: aiPolicy.reasons },
  };
}
