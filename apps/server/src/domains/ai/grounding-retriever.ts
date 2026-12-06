import { type Concept, DEFAULT_DOMAIN_ID } from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import { type PolicyEgress, evaluatePolicy } from "../../core/policy.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";

/**
 * v1.4 AI 发现前置本机概念检索补料（ADR-085，契约 06 §五）：
 * 纯本机确定性三档检索（≤10ms，0 额外模型调用），在发往 LLM 前为当前切块召回最相关的
 * 本机已确认概念只读参考词表：
 * - Tier 1（+100）：`name` 或 `aliases[]`（长度 ≥ 2）作为子串出现在切块原文或文档标题；
 * - Tier 2（+50）：与当前文档共享至少一个非默认自定义知识域或 `source_tags`；
 * - Tier 3（+20）：从切块 Markdown 标题与高频实词构造 `store.search`（`fts_concepts` BM25）补召。
 *
 * 严格隔离门：
 * - 任意通道一律排除证据命中黑名单（`ignore_paths` / `excluded_by_blacklist`）的概念；
 * - `cloud_api` 通道仅放行独立概念（0 证据文档）或「全来源无黑名单且至少 1 篇来源在
 *   `ai_processing` 白名单内」的概念；若开启云端 `skip_document`，额外排除含 `pii_tagged`
 *   来源的概念；
 * - 硬预算截断：最多 25 条概念且总字数 ≤ 1,800 字（超限则跳过后续条目，确保不撑爆上下文）。
 */

const TIER1_SCORE = 100;
const TIER2_SCORE = 50;
const TIER3_SCORE = 20;
const MAX_GROUNDING_CONCEPTS = 25;
const MAX_GROUNDING_CHARS = 1800;
const MAX_SUMMARY_CHARS = 80;
const MAX_FTS_QUERIES = 6;
const MAX_FTS_LIMIT = 15;
const MAX_FTS_HITS = 15;

const GROUNDING_HEADER = "【本机已确认概念参考（只读词表，禁止凭此编造原文未出现的内容）】";

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "have",
  "will",
  "your",
  "into",
  "about",
  "when",
  "where",
  "which",
  "while",
  "there",
  "their",
  "then",
  "than",
  "also",
  "more",
  "some",
  "such",
  "only",
  "very",
  "true",
  "false",
  "null",
  "undefined",
  "http",
  "https",
  "我们",
  "你们",
  "他们",
  "这个",
  "那个",
  "这些",
  "那些",
  "可以",
  "需要",
  "应该",
  "通过",
  "进行",
  "使用",
  "以及",
  "或者",
  "但是",
  "如果",
  "因为",
  "所以",
  "什么",
  "怎么",
  "如何",
  "目前",
  "现在",
  "已经",
  "没有",
  "不是",
  "就是",
  "一个",
  "一种",
  "部分",
  "问题",
  "方案",
  "内容",
  "说明",
  "总结",
  "概述",
]);

export interface GroundingRetrieveInput {
  readonly store: Pick<
    ReadModelStore,
    "getOntology" | "getAccessPolicyState" | "getDocumentById" | "search"
  >;
  readonly certified: readonly Concept[];
  readonly docRuntime: RuntimeDocument;
  readonly chunkText: string;
  readonly egress: PolicyEgress;
  readonly piiSkipForCloud: boolean;
}

export interface GroundingResult {
  /** 已按 Top 25 与 ≤ 1,800 字硬截断的只读参考块（0 命中时为空串）。 */
  readonly referenceBlock: string;
  /** 实际进入参考块的概念清单（已按排序与预算截断）。 */
  readonly concepts: readonly Concept[];
}

function normalizeForMatch(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ");
}

function clipText(raw: string, maxChars: number): string {
  const trimmed = raw.replace(/\s+/g, " ").trim();
  const chars = Array.from(trimmed);
  if (chars.length <= maxChars) {
    return trimmed;
  }
  return `${chars.slice(0, maxChars - 1).join("")}…`;
}

function isConceptEligibleForGrounding(
  concept: Concept,
  input: Pick<GroundingRetrieveInput, "store" | "egress" | "piiSkipForCloud">,
  ignorePaths: ReturnType<ReadModelStore["getOntology"]>["ignore_paths"],
  ignorePrefixes: readonly string[],
  accessPolicy: ReturnType<ReadModelStore["getAccessPolicyState"]>["access_policy"],
): boolean {
  if (
    concept.certification !== "certified" ||
    concept.lifecycle !== "active" ||
    concept.format_status !== "valid"
  ) {
    return false;
  }

  for (const ev of concept.evidence) {
    if (isBlacklistedRelPath(ev.relative_path, ignorePaths)) {
      return false;
    }
    const doc = input.store.getDocumentById(ev.document_id);
    if (doc?.document.excluded_by_blacklist) {
      return false;
    }
    if (input.egress === "cloud_api" && input.piiSkipForCloud && doc?.pii_tagged === true) {
      return false;
    }
  }

  if (input.egress === "local_loopback") {
    return true;
  }

  // 云端模式（ADR-085）：独立概念（0 证据）直接放行；有证据概念须至少 1 篇来源在
  // ai_processing 白名单内（且上文已确认全来源 0 黑名单命中）。
  if (concept.evidence.length === 0) {
    return true;
  }
  const facts = { access_policy: accessPolicy, ignore_path_prefixes: ignorePrefixes };
  return concept.evidence.some((ev) => {
    const liveDoc = input.store.getDocumentById(ev.document_id);
    return (
      evaluatePolicy(
        { kind: "local_owner" },
        "ai.batch_compile",
        {
          kind: "document",
          document_id: ev.document_id,
          relative_path: liveDoc?.document.relative_path ?? ev.relative_path,
        },
        "cloud_api",
        facts,
      ).decision === "allow"
    );
  });
}

/** 从当前切块提取 Markdown 标题短语与高频实词（去停用词），供 Tier 3 FTS5 补召。 */
function extractFtsQueryTerms(chunkText: string, documentTitle: string): string[] {
  const queries: string[] = [];
  const seen = new Set<string>();
  const pushTerm = (raw: string): void => {
    const cleaned = raw
      .replace(/[#*`[\]()<>|]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const norm = cleaned.toLowerCase();
    if (norm.length < 2 || STOPWORDS.has(norm) || seen.has(norm)) {
      return;
    }
    seen.add(norm);
    queries.push(cleaned);
  };

  // 1. 优先提取 Markdown 标题里的短语词元
  const headingMatches = chunkText.matchAll(/^#{1,4}\s+(.+)$/gm);
  for (const match of headingMatches) {
    const heading = (match[1] ?? "").trim();
    for (const part of heading.split(/[，。、；：！？/（）()【】[\]\s—–-]+/)) {
      if (Array.from(part).length >= 2 && Array.from(part).length <= 16) {
        pushTerm(part);
      }
      if (queries.length >= 3) break;
    }
    if (queries.length >= 3) break;
  }
  if (queries.length < 3 && documentTitle.trim().length >= 2) {
    for (const part of documentTitle.split(/[，。、；：！？/（）()【】[\]\s—–-]+/)) {
      if (Array.from(part).length >= 2 && Array.from(part).length <= 16) {
        pushTerm(part);
      }
      if (queries.length >= 3) break;
    }
  }

  // 2. 从正文提取高频实词（英文/数字 3+ 字符词元，或 2-6 字中文连续词段）
  const freq = new Map<string, { display: string; count: number }>();
  const tokenMatches = chunkText.matchAll(/[A-Za-z][A-Za-z0-9_-]{2,24}|[\u4e00-\u9fff]{2,6}/g);
  for (const match of tokenMatches) {
    const token = match[0];
    const norm = token.toLowerCase();
    if (STOPWORDS.has(norm) || seen.has(norm)) {
      continue;
    }
    const existing = freq.get(norm);
    if (existing) {
      existing.count += 1;
    } else {
      freq.set(norm, { display: token, count: 1 });
    }
  }
  const topTokens = [...freq.values()]
    .sort((a, b) => b.count - a.count || a.display.localeCompare(b.display, "zh-Hans-CN"))
    .slice(0, MAX_FTS_QUERIES);
  for (const entry of topTokens) {
    if (queries.length >= MAX_FTS_QUERIES) break;
    pushTerm(entry.display);
  }
  return queries.slice(0, MAX_FTS_QUERIES);
}

function formatConceptLine(concept: Concept): string {
  const aliasPart =
    concept.aliases.length > 0 ? `（别名：${concept.aliases.slice(0, 4).join("、")}）` : "";
  const summaryPart = clipText(concept.summary, MAX_SUMMARY_CHARS);
  return `- ${concept.name}${aliasPart}｜${summaryPart}`;
}

/** 按单切块执行确定性三档本机概念检索与预算截断。 */
export function retrieveGroundingConcepts(input: GroundingRetrieveInput): GroundingResult {
  const ontology = input.store.getOntology();
  const ignorePaths = ontology.ignore_paths;
  const ignorePrefixes = ignorePaths.map((entry) => entry.path_prefix);
  const { access_policy: accessPolicy } = input.store.getAccessPolicyState();

  const eligible = input.certified.filter((concept) =>
    isConceptEligibleForGrounding(concept, input, ignorePaths, ignorePrefixes, accessPolicy),
  );
  if (eligible.length === 0) {
    return { referenceBlock: "", concepts: [] };
  }

  const eligibleById = new Map<string, Concept>();
  for (const concept of eligible) {
    eligibleById.set(concept.id, concept);
  }

  const normalizedHaystack = `${normalizeForMatch(input.docRuntime.document.title)}\n${normalizeForMatch(input.chunkText)}`;
  const docCustomDomains = new Set(
    (input.docRuntime.resolved_domain_ids ?? []).filter((id) => id !== DEFAULT_DOMAIN_ID),
  );
  const docSourceTags = new Set(
    (input.docRuntime.source_tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean),
  );

  const scores = new Map<string, number>();
  const addScore = (id: string, delta: number): void => {
    scores.set(id, (scores.get(id) ?? 0) + delta);
  };

  // Tier 1（+100）：精确词条命中（name / aliases，长度 ≥ 2 排除单字噪音）
  // Tier 2（+50）：同非默认知识域或同 source_tags
  for (const concept of eligible) {
    const terms = [concept.name, ...concept.aliases];
    const hitTier1 = terms.some((term) => {
      const norm = normalizeForMatch(term);
      return Array.from(norm).length >= 2 && normalizedHaystack.includes(norm);
    });
    if (hitTier1) {
      addScore(concept.id, TIER1_SCORE);
    }

    const sharesDomain =
      docCustomDomains.size > 0 &&
      concept.domain_ids.some((id) => id !== DEFAULT_DOMAIN_ID && docCustomDomains.has(id));
    const sharesTag =
      docSourceTags.size > 0 &&
      concept.tags.some((tag) => docSourceTags.has(tag.trim().toLowerCase()));
    if (sharesDomain || sharesTag) {
      addScore(concept.id, TIER2_SCORE);
    }
  }

  // Tier 3（+20）：fts_concepts BM25 补召（最多取前 15 个不重复合规概念）
  const ftsTerms = extractFtsQueryTerms(input.chunkText, input.docRuntime.document.title);
  const ftsHitIds = new Set<string>();
  for (const term of ftsTerms) {
    if (ftsHitIds.size >= MAX_FTS_HITS) break;
    try {
      const res = input.store.search({ q: term, limit: MAX_FTS_LIMIT });
      for (const hit of res.concepts) {
        if (ftsHitIds.size >= MAX_FTS_HITS) break;
        if (hit.certification === "certified" && eligibleById.has(hit.id)) {
          ftsHitIds.add(hit.id);
        }
      }
    } catch {
      // 单条 FTS 词元异常不阻断主发现流程
    }
  }
  for (const id of ftsHitIds) {
    addScore(id, TIER3_SCORE);
  }

  if (scores.size === 0) {
    return { referenceBlock: "", concepts: [] };
  }

  // 稳定排序：总分降序 → evidence 数降序 → 名称升序
  const ranked = [...scores.entries()]
    .map(([id, score]) => ({ concept: eligibleById.get(id)!, score }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.concept.evidence.length - a.concept.evidence.length ||
        a.concept.name.localeCompare(b.concept.name, "zh-Hans-CN"),
    );

  // 硬截断：最多 25 条且总字数 ≤ 1,800 字
  const lines: string[] = [GROUNDING_HEADER];
  const selected: Concept[] = [];
  let totalChars = Array.from(GROUNDING_HEADER).length;
  for (const item of ranked) {
    if (selected.length >= MAX_GROUNDING_CONCEPTS) {
      break;
    }
    const line = formatConceptLine(item.concept);
    const lineChars = Array.from(line).length + 1; // +1 for newline
    if (totalChars + lineChars > MAX_GROUNDING_CHARS) {
      break;
    }
    lines.push(line);
    selected.push(item.concept);
    totalChars += lineChars;
  }

  if (selected.length === 0) {
    return { referenceBlock: "", concepts: [] };
  }
  return {
    referenceBlock: lines.join("\n"),
    concepts: selected,
  };
}
