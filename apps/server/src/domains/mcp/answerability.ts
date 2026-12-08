import type { CheckAnswerableResponse, CheckAnswerableStatus } from "@cheeses/shared";
import {
  type McpAuditIdentity,
  type McpAuditWriter,
  normalizeText,
  sanitizeAuditQuerySnippet,
  splitSearchTerms,
} from "./gate-shared.js";
import type { McpReadGate } from "./read-gate.js";

/**
 * 确定性三态可答性预检（R10 / AC-R10-02 / 契约 07 §2.2）：
 * - 纯确定性分词 + 概念名/别名/标签子串匹配，经读侧门禁内存镜像先过滤再判定；
 * - `≤ 200ms` 恒成立（本地库规模纯内存匹配）、零 LLM Token（绝不调模型）；
 * - 返回 `covered / partial / uncovered` 三态 + 仅含已授权概念的 `matched_concepts[]`
 *   + 未命中关键词 `missing_terms[]` + 确定性生成的澄清建议 `suggestions[]`；
 * - 同一函数供 MCP 工具 `check_answerable` 与 `POST /api/mcp/check-answerable` 共用
 *   （单一真身零漂移），两种入口均落 `ai_audit_logs`（category `mcp_query`）。
 */

/** 中文高频虚词与复合疑问词表（确定性停用词，避免把「是什么/的/什么」等误报为概念缺口）。 */
const STOPWORD_SET: ReadonlySet<string> = new Set([
  "介绍一下",
  "介绍下",
  "是什么",
  "什么是",
  "有哪些",
  "怎么用",
  "为什么",
  "的区别",
  "一下",
  "介绍",
  "什么",
  "关于",
  "怎么",
  "怎样",
  "如何",
  "请问",
  "区别",
  "吗",
  "呢",
  "吧",
  "啊",
  "呀",
  "的",
  "了",
  "是",
  "在",
  "有",
  "和",
  "与",
  "或",
  "及",
  "请",
  "帮我",
  "我想",
  "我要",
  "看看",
  "查查",
  "查找",
  "搜索",
  "讲讲",
  "说明",
  "解释",
  "哪些",
  "the",
  "a",
  "an",
  "of",
  "is",
  "are",
  "what",
  "how",
  "why",
  "which",
  "who",
  "where",
  "when",
  "does",
  "do",
  "can",
  "tell",
  "me",
  "please",
  "about",
  "and",
  "or",
  "to",
  "in",
  "on",
]);

/** 首尾剥离用复合停用词（按长度降序，避免短词截断长词）。 */
const EDGE_COMPOUND_STOPWORDS: readonly string[] = [
  "介绍一下",
  "介绍下",
  "是什么",
  "什么是",
  "有哪些",
  "怎么用",
  "为什么",
  "的区别",
  "请问",
  "帮我",
  "我想",
  "我要",
  "看看",
  "查查",
  "查找",
  "搜索",
  "讲讲",
  "说明",
  "解释",
  "一下",
  "介绍",
  "什么",
  "关于",
  "怎么",
  "怎样",
  "如何",
  "哪些",
];

const TRAILING_PARTICLES: readonly string[] = ["吗", "呢", "吧", "的"];

export interface McpAnswerabilityDeps {
  readonly gate: McpReadGate;
  /** 审计写入器（与读侧门禁同一保留天数来源）。 */
  readonly auditWriter: McpAuditWriter;
}

export class McpAnswerabilityService {
  private readonly gate: McpReadGate;
  private readonly auditWriter: McpAuditWriter;

  constructor(deps: McpAnswerabilityDeps) {
    this.gate = deps.gate;
    this.auditWriter = deps.auditWriter;
  }

  /**
   * 三态判定入口（MCP 工具与 HTTP 试测框共用）：同一库状态 + 同一问题恒得同一结论。
   * `identity` 由调用方按入口注入（stdio/HTTP MCP → AIConsumer；设置页试测 → LocalOwner）。
   */
  async checkAnswerable(
    identity: McpAuditIdentity,
    question: string,
  ): Promise<CheckAnswerableResponse> {
    const startedAt = Date.now();
    const authorized = this.gate.listAuthorizedConcepts();

    // 命中判定（方向 1）：任一词条（名称/别名/标签）作为子串出现在规范化问题中。
    const normalizedQuestion = normalizeText(question);
    let matched = authorized.filter((record) =>
      this.gate
        .conceptSearchTerms(record)
        .some((term) => term.trim().length > 0 && normalizedQuestion.includes(normalizeText(term))),
    );

    const questionTokens = extractQuestionTokens(question);

    // 兜底判定（方向 1 命中为 0 时）：非停用词词元被 conceptSearchTerms 子串包含（与 search_concepts 同口径），
    // 命中部分词元返回 partial 并引导调用 search_concepts，不再误报 uncovered。
    let usedFallback = false;
    if (matched.length === 0 && questionTokens.length > 0) {
      const fallbackMatched = authorized.filter((record) =>
        this.gate.conceptSearchTerms(record).some((term) => {
          const normalizedTerm = normalizeText(term);
          return (
            normalizedTerm.length > 0 &&
            questionTokens.some((token) => normalizedTerm.includes(token))
          );
        }),
      );
      if (fallbackMatched.length > 0) {
        matched = fallbackMatched;
        usedFallback = true;
      }
    }

    // 缺口判定（方向 2）：非停用词的问题词元，未被任何命中概念的词条吸纳即记为缺失。
    const matchedTermPool = new Set<string>();
    for (const record of matched) {
      for (const term of this.gate.conceptSearchTerms(record)) {
        const normalized = normalizeText(term);
        if (normalized.length > 0) {
          matchedTermPool.add(normalized);
        }
      }
    }
    const missingTerms = questionTokens.filter((token) => !isTermConsumed(token, matchedTermPool));

    const status: CheckAnswerableStatus =
      matched.length === 0
        ? "uncovered"
        : usedFallback || missingTerms.length > 0
          ? "partial"
          : "covered";

    this.auditWriter.write(
      identity,
      "check_answerable",
      startedAt,
      "ok",
      matched.map((record) => record.concept.id),
      `question="${sanitizeAuditQuerySnippet(question)}"，三态=${status}，命中 ${matched.length}，缺口 ${missingTerms.length}（0 Token）`,
    );

    return {
      status,
      matched_concepts: matched.map((record) => ({
        id: record.concept.id,
        name: record.concept.name,
      })),
      missing_terms: missingTerms,
      suggestions: buildSuggestions(status, missingTerms, usedFallback),
    };
  }
}

/**
 * 缺口吸纳规则：词元与命中概念词条互为子串（相等/被短语包含/包含短语）即视为已被
 * 消化（CJK 无分词边界，靠双向子串吸纳整词短语）。
 */
function isTermConsumed(token: string, matchedTermPool: ReadonlySet<string>): boolean {
  if (matchedTermPool.size === 0) {
    return false;
  }
  if (matchedTermPool.has(token)) {
    return true;
  }
  for (const term of matchedTermPool) {
    if (term.includes(token) || token.includes(term)) {
      return true;
    }
  }
  return false;
}

/** 轻量首尾停用词剥离 + 停用词过滤，提取去重非停用词词元。 */
function extractQuestionTokens(question: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const rawToken of splitSearchTerms(question)) {
    const cleaned = stripEdgeStopwords(rawToken);
    if (cleaned.length === 0 || STOPWORD_SET.has(cleaned) || seen.has(cleaned)) {
      continue;
    }
    seen.add(cleaned);
    result.push(cleaned);
  }
  return result;
}

function stripEdgeStopwords(token: string): string {
  let current = token;
  let changed = true;
  while (changed && current.length > 0) {
    changed = false;
    if (STOPWORD_SET.has(current)) {
      return "";
    }
    for (const sw of EDGE_COMPOUND_STOPWORDS) {
      if (current.startsWith(sw)) {
        current = current.slice(sw.length);
        changed = true;
        break;
      }
      if (current.endsWith(sw)) {
        current = current.slice(0, current.length - sw.length);
        changed = true;
        break;
      }
    }
    if (!changed) {
      for (const particle of TRAILING_PARTICLES) {
        if (current.endsWith(particle) && current.length > particle.length) {
          current = current.slice(0, current.length - particle.length);
          changed = true;
          break;
        }
      }
    }
  }
  return current;
}

/** 确定性澄清建议（uncovered / partial 必非空；covered 恒空）。 */
function buildSuggestions(
  status: CheckAnswerableStatus,
  missingTerms: readonly string[],
  usedFallback: boolean,
): string[] {
  if (status === "covered") {
    return [];
  }
  const gapText = missingTerms.join("、");
  if (status === "uncovered") {
    if (missingTerms.length === 0) {
      return ["请提供更具体的概念名称或关键词，或先调用 search_concepts 检索已开放概念。"];
    }
    return [
      `当前开放知识域中没有检索到与这些关键词相关的已确认概念：${gapText}。`,
      "请先在笔记中沉淀并确认相关概念，或改用已有的概念名称重新提问。",
    ];
  }
  if (usedFallback) {
    return [
      "本次提问仅通过部分词元模糊命中相关概念，建议先调用 search_concepts 检索确认具体概念。",
      ...(missingTerms.length > 0 ? [`以下关键词暂无对应已确认概念：${gapText}。`] : []),
    ];
  }
  return [
    `本次提问已部分命中，但以下关键词暂无对应已确认概念：${gapText}。`,
    "可调用 search_concepts 检索相关概念，或先针对已命中的概念继续追问。",
  ];
}
