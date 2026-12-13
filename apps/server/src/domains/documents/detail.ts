import fs from "node:fs";
import {
  type AuthContext,
  CheesesError,
  DEFAULT_DOMAIN_ID,
  type DocumentDetailResponse,
  type DocumentLineBinding,
  type DocumentMentionedConcept,
  type DocumentResolvedDomain,
} from "@cheeses/shared";
import { assertPathInSandbox } from "../../boot/sandbox.js";
import type { AuditChainManager } from "../../core/audit-chain.js";
import {
  isBlacklistedRelPath,
  isPendingEvidenceQuarantined,
  stripIgnorePathSlashes,
} from "../../core/ignore-paths.js";
import { loadCurrentSource } from "../../core/loader-current-source.js";
import { canActorSeeAuthor } from "../../core/member-source-dirs.js";
import { evaluatePolicy } from "../../core/policy.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { extractSourceTags } from "../../core/source-tags.js";
import type { DiscovererPort } from "../discovery/index.js";
import { listDocumentLinkedConcepts, resolveDocumentDomains } from "../ontology/index.js";
import { listValidCertifiedConcepts } from "./scanner.js";

function parseLocatorLine(locator: string): number | null {
  const m = /^L?(\d+)$/i.exec(locator.trim());
  if (!m?.[1]) return null;
  const parsed = Number.parseInt(m[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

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

  // v2.0 M18（R18 / 剧本 21 ②）：划词提及补 `created_by_user_id`（按 certified 概念反查，
  // pending 提及恒 null）供前端联表 org users 展示「姓名（部门 · 角色）」同名消歧。
  const certifiedCreatorById = new Map(
    certifiedConcepts.map((concept) => [concept.id, concept.created_by_user_id ?? null] as const),
  );
  const mergedMentions: DocumentMentionedConcept[] = (discovered?.mentioned_concepts ?? []).map(
    (item) => ({
      ...item,
      match_source: "wikilink" as const,
      created_by_user_id:
        item.kind === "certified" && item.id ? (certifiedCreatorById.get(item.id) ?? null) : null,
    }),
  );
  const certifiedMentionById = new Map<string, DocumentMentionedConcept>();
  for (const mention of mergedMentions) {
    if (mention.kind === "certified" && mention.id) {
      certifiedMentionById.set(mention.id, mention);
    }
  }

  const lineBindings: Record<string, DocumentLineBinding[]> = {};
  const addLineBinding = (lineNo: number, binding: DocumentLineBinding) => {
    const key = `L${lineNo}`;
    let list = lineBindings[key];
    if (!list) {
      list = [];
      lineBindings[key] = list;
    }
    const entityId =
      binding.kind === "certified"
        ? `certified::${binding.concept_id ?? ""}`
        : `pending::${binding.pending_key ?? ""}`;
    const existing = list.find((item) => {
      const itemId =
        item.kind === "certified"
          ? `certified::${item.concept_id ?? ""}`
          : `pending::${item.pending_key ?? ""}`;
      return itemId === entityId;
    });
    if (existing) {
      const mergedTerms = new Set([...existing.matched_terms, ...binding.matched_terms]);
      existing.matched_terms = [...mergedTerms];
      if (binding.match_source === "evidence") {
        existing.match_source = "evidence";
      }
      return;
    }
    list.push(binding);
  };

  // 1) Explicit evidence[] bindings (highest precedence: disambiguates homonyms per line).
  for (const concept of certifiedConcepts) {
    const matchingEvidences = concept.evidence.filter(
      (ev) => ev.document_id === runtimeDoc.document.id,
    );
    if (matchingEvidences.length === 0) continue;

    const parsedLines = matchingEvidences
      .map((ev) => parseLocatorLine(ev.locator))
      .filter((n): n is number => n !== null);
    const targets = [...new Set([concept.name, ...concept.aliases].filter(Boolean))];

    for (const lineNo of parsedLines) {
      addLineBinding(lineNo, {
        kind: "certified",
        concept_id: concept.id,
        name: concept.name,
        summary: concept.summary,
        match_source: "evidence",
        matched_terms: targets,
      });
    }

    const existing = certifiedMentionById.get(concept.id);
    if (existing) {
      const lineSet = new Set<number>([...(existing.lines ?? []), ...parsedLines]);
      existing.lines = [...lineSet].sort((a, b) => a - b);
      const evLineSet = new Set<number>([...(existing.evidence_lines ?? []), ...parsedLines]);
      existing.evidence_lines = [...evLineSet].sort((a, b) => a - b);
      const targetSet = new Set<string>([...(existing.matched_targets ?? []), ...targets]);
      existing.matched_targets = [...targetSet];
      if (!existing.summary) {
        existing.summary = concept.summary;
      }
    } else {
      const firstEv = matchingEvidences[0]!;
      const sortedLines = [...new Set(parsedLines)].sort((a, b) => a - b);
      const added: DocumentMentionedConcept = {
        kind: "certified",
        id: concept.id,
        name: concept.name,
        summary: concept.summary,
        locator: firstEv.locator,
        excerpt: firstEv.excerpt,
        lines: sortedLines.length > 0 ? sortedLines : undefined,
        matched_targets: targets,
        match_source: "evidence",
        evidence_lines: sortedLines.length > 0 ? sortedLines : undefined,
        created_by_user_id: concept.created_by_user_id ?? null,
      };
      mergedMentions.push(added);
      certifiedMentionById.set(concept.id, added);
    }
  }

  // 2) Wikilink-matched mentions also populate line_bindings for deterministic per-line lookup.
  for (const mention of discovered?.mentioned_concepts ?? []) {
    const lines = mention.lines ?? [];
    const fallbackLine = parseLocatorLine(mention.locator);
    const allLines = lines.length > 0 ? lines : fallbackLine ? [fallbackLine] : [];
    const terms =
      mention.matched_targets && mention.matched_targets.length > 0
        ? mention.matched_targets
        : [mention.name];
    for (const lineNo of allLines) {
      addLineBinding(lineNo, {
        kind: mention.kind,
        ...(mention.id ? { concept_id: mention.id } : {}),
        ...(mention.pending_key ? { pending_key: mention.pending_key } : {}),
        name: mention.name,
        ...(mention.summary ? { summary: mention.summary } : {}),
        match_source: "wikilink",
        matched_terms: terms,
      });
    }
  }

  // 3) Persisted pending candidates (AST 双链 / LLM 发现统一承载，契约 06 §5.1)：证据指向本文的
  //    `pendingConcepts` 与文档列表 `pending_count`（tree.ts）保持同口径，按 `pending_key` 与
  //    wikilink 在途候选去重合并——否则列表报「待确认 N」而详情侧栏为空（`ADR-071` 验收反馈修复）。
  const pendingMentionByKey = new Map<string, DocumentMentionedConcept>();
  for (const mention of mergedMentions) {
    if (mention.kind === "pending" && mention.pending_key) {
      pendingMentionByKey.set(mention.pending_key, mention);
    }
  }
  const resolveDoc = (docId: string) => store.getDocumentById(docId)?.document;
  for (const pending of store.listPendingConcepts(auth)) {
    // ADR-071 ②：证据任一条命中 ignore_paths（含移入黑名单后的实时文档路径）整条隔离。
    if (isPendingEvidenceQuarantined(pending.evidence, ignorePaths, resolveDoc)) {
      continue;
    }
    const matchingEvidences = pending.evidence.filter(
      (ev) => ev.document_id === runtimeDoc.document.id,
    );
    if (matchingEvidences.length === 0) continue;

    const parsedLines = matchingEvidences
      .map((ev) => parseLocatorLine(ev.locator))
      .filter((n): n is number => n !== null);
    const targets = [...new Set([pending.name, ...(pending.draft_aliases ?? [])].filter(Boolean))];

    const existing = pendingMentionByKey.get(pending.pending_key);
    if (existing) {
      const lineSet = new Set<number>([...(existing.lines ?? []), ...parsedLines]);
      existing.lines = [...lineSet].sort((a, b) => a - b);
      const evLineSet = new Set<number>([...(existing.evidence_lines ?? []), ...parsedLines]);
      existing.evidence_lines = [...evLineSet].sort((a, b) => a - b);
      const targetSet = new Set<string>([...(existing.matched_targets ?? []), ...targets]);
      existing.matched_targets = [...targetSet];
      if (!existing.summary && pending.draft_summary) {
        existing.summary = pending.draft_summary;
      }
      continue;
    }

    const firstEv = matchingEvidences[0]!;
    const sortedLines = [...new Set(parsedLines)].sort((a, b) => a - b);
    const added: DocumentMentionedConcept = {
      kind: "pending",
      pending_key: pending.pending_key,
      name: pending.name,
      ...(pending.draft_summary ? { summary: pending.draft_summary } : {}),
      locator: firstEv.locator,
      excerpt: firstEv.excerpt,
      lines: sortedLines.length > 0 ? sortedLines : undefined,
      matched_targets: targets,
      match_source: "evidence",
      evidence_lines: sortedLines.length > 0 ? sortedLines : undefined,
      created_by_user_id: null,
    };
    mergedMentions.push(added);
    pendingMentionByKey.set(pending.pending_key, added);

    for (const lineNo of sortedLines) {
      addLineBinding(lineNo, {
        kind: "pending",
        pending_key: pending.pending_key,
        name: pending.name,
        ...(pending.draft_summary ? { summary: pending.draft_summary } : {}),
        match_source: "evidence",
        matched_terms: targets,
      });
    }
  }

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
