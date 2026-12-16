import fs from "node:fs";
import {
  type AuthContext,
  CheesesError,
  DEFAULT_DOMAIN_ID,
  type DocumentDetailResponse,
  type DocumentResolvedDomain,
} from "@cheeses/shared";
import { assertPathInSandbox } from "../../boot/sandbox.js";
import type { AuditChainManager } from "../../core/audit-chain.js";
import { isBlacklistedRelPath, stripIgnorePathSlashes } from "../../core/ignore-paths.js";
import { loadCurrentSource } from "../../core/loader-current-source.js";
import { canActorSeeAuthor } from "../../core/member-source-dirs.js";
import { evaluatePolicy } from "../../core/policy.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { extractSourceTags } from "../../core/source-tags.js";
import type { DiscovererPort } from "../discovery/index.js";
import { listDocumentLinkedConcepts, resolveDocumentDomains } from "../ontology/index.js";
import { buildDocumentMentionsProjection } from "./document-mentions.js";
import { listValidCertifiedConcepts } from "./scanner.js";

/**
 * `GET /api/documents/:id` read projection (contract 07 §2.2 / M6 ADR-038):
 * original markdown, `source_tags[]`, `wikilinks[]`, `mentioned_concepts[]`,
 * `line_bindings` (per-line exact disambiguation map) and `ambiguous_wikilinks`.
 */
export function getDocumentDetailCore(
  libraryRealDir: string,
  store: ReadModelStore,
  discoverer: DiscovererPort,
  id: string,
  auth?: AuthContext,
  auditChain?: AuditChainManager,
  ifMatch?: string,
): DocumentDetailResponse {
  const runtimeDoc = store.getDocumentById(id);
  if (!runtimeDoc || !canActorSeeAuthor(auth, runtimeDoc.document.author_user_id)) {
    throw new CheesesError(404, "NOT_FOUND", "未找到对应的原始文档。");
  }

  if (
    auth?.kind === "user" &&
    auth.system_role === "owner" &&
    runtimeDoc.document.author_user_id &&
    runtimeDoc.document.author_user_id !== auth.user_id
  ) {
    auditChain?.appendAndFlush({
      actorUserId: auth.user_id,
      actorRole: auth.system_role,
      actionId: "document.owner_read_private",
      riskTier: "L1",
      targetRef: runtimeDoc.document.id,
      outcome: "ok",
      detailSummary: `Owner read private document ${runtimeDoc.document.id}`,
    });
  }

  let contentMarkdown = runtimeDoc.content_markdown;
  if (ifMatch !== undefined) {
    // 浮卡操作前重新核对扫描快照，不把尚未同步的正文与旧行绑定拼在一起。
    const live = loadCurrentSource(libraryRealDir, runtimeDoc.document.relative_path);
    live.assertUnchanged();
    if (live.hash !== runtimeDoc.document.content_hash || ifMatch !== JSON.stringify(live.hash)) {
      throw new CheesesError(422, "VALIDATION_ERROR", "原文已变化，请同步后核对出处。");
    }
    contentMarkdown = live.raw;
  } else if (contentMarkdown === undefined) {
    const absPath = assertPathInSandbox(libraryRealDir, runtimeDoc.document.relative_path);
    if (fs.existsSync(absPath)) {
      contentMarkdown = fs.readFileSync(absPath, "utf8");
    } else {
      contentMarkdown = "";
    }
  }

  const certifiedConcepts = listValidCertifiedConcepts(store);
  // ADR-039（AC-R1-05）：黑名单文档详情保持只读可访问（带 excluded_by_blacklist 投影），
  // 但 mentioned/pending 计算沿用「跳过黑名单」的发现结果——不做单篇发现、不产候选。
  // ADR-071 ②：用户排除目录（ignore_paths）与系统黑名单同口径——AI/发现层对已排除
  // 目录零可见（不跑发现器、不产候选、不并持久化 pending），文档本体仍只读可访问。
  const ignorePaths = store.getOntology().ignore_paths;
  const isBlacklisted =
    runtimeDoc.document.excluded_by_blacklist ||
    isBlacklistedRelPath(runtimeDoc.document.relative_path, ignorePaths);
  const discovered = isBlacklisted
    ? undefined
    : discoverer
        .discover({
          documents: [{ document: runtimeDoc.document, content_markdown: contentMarkdown }],
          certifiedConcepts,
          decisions: store.getDecisions(),
        })
        .documents.get(runtimeDoc.document.id);

  const { mentioned_concepts: mergedMentions, line_bindings: lineBindings } =
    buildDocumentMentionsProjection({
      documentId: runtimeDoc.document.id,
      discoveredMentions: discovered?.mentioned_concepts ?? [],
      certifiedConcepts,
      pendingConcepts: store.listPendingConcepts(auth),
      ignorePaths,
      resolveDoc: (docId) => store.getDocumentById(docId)?.document,
    });

  // v1.3（ADR-073）：「所属知识域」节与前台 AI 策略预告——每次请求现读最新本体/概念/策略
  //（零缓存零过期：本函数不走任何派生列缓存，直接以当前 store 快照实时解析）。
  const ontology = store.getOntology();
  const { access_policy } = store.getAccessPolicyState();
  const linkedConcepts = listDocumentLinkedConcepts(
    [...store.conceptsById.values()].map((record) => record.concept),
    runtimeDoc.document.id,
  );
  const resolution = resolveDocumentDomains({
    document: runtimeDoc.document,
    docTags: extractSourceTags(contentMarkdown),
    conceptTags: collectDocumentConceptTags(store, runtimeDoc.document.id),
    linkedConcepts,
    domains: ontology.domains,
  });
  const domainById = new Map(ontology.domains.map((domain) => [domain.id, domain]));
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
      document_id: runtimeDoc.document.id,
      relative_path: runtimeDoc.document.relative_path,
    },
    "cloud_api",
    {
      access_policy,
      ignore_path_prefixes: ontology.ignore_paths.map((entry) =>
        stripIgnorePathSlashes(entry.path_prefix),
      ),
    },
  );

  const docError = store.listUnresolvedDiscoveryErrors?.().get(runtimeDoc.document.id);

  return {
    document: runtimeDoc.document,
    content_markdown: contentMarkdown,
    wikilinks: isBlacklisted ? [] : (discovered?.wikilinks ?? runtimeDoc.wikilinks),
    mentioned_concepts: mergedMentions,
    line_bindings: lineBindings,
    ambiguous_wikilinks: isBlacklisted ? [] : (discovered?.ambiguous_wikilinks ?? []),
    source_tags: extractSourceTags(contentMarkdown),
    ...(runtimeDoc.pii_tagged ? { pii_tagged: true } : {}),
    ...(runtimeDoc.pii_tagged && runtimeDoc.pii_hit_summary
      ? { pii_hit_summary: runtimeDoc.pii_hit_summary }
      : {}),
    ...(docError
      ? { discovery_error: docError.reason, discovery_error_at: docError.failed_at }
      : {}),
    resolved_domains: resolvedDomains,
    ai_policy_decision: { decision: aiPolicy.decision, reasons: aiPolicy.reasons },
  };
}

/** 该文关联（active + valid）概念 tags 并集（match_tags 命中数据源，零缓存现取）。 */
function collectDocumentConceptTags(store: ReadModelStore, docId: string): string[] {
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
}
