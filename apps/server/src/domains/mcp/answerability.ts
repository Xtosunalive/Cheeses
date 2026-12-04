import type { CheckAnswerableResponse, CheckAnswerableStatus } from "@cheeses/shared";
import {
  type McpAuditIdentity,
  type McpAuditWriter,
  normalizeText,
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

/** 中文高频虚词表（确定性停用词，避免把「的/是/什么」等误报为概念缺口）。 */
const STOPWORD_SET: ReadonlySet<string> = new Set([
  "一下",
  "介绍",
  "什么",
  "关于",
  "怎么",
  "怎样",
  "如何",
  "吗",
  "呢",
  "吧",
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
  "please",
  "about",
  "and",
  "or",
  "to",
  "in",
  "on",
]);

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
    const matched = authorized.filter((record) =>
      this.gate
        .conceptSearchTerms(record)
        .some((term) => term.trim().length > 0 && normalizedQuestion.includes(normalizeText(term))),
    );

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
    const missingTerms = [
      ...new Set(splitSearchTerms(question).filter((token) => !STOPWORD_SET.has(token))),
    ].filter((token) => !isTermConsumed(token, matchedTermPool));

    const status: CheckAnswerableStatus =
      matched.length === 0 ? "uncovered" : missingTerms.length === 0 ? "covered" : "partial";

    this.auditWriter.write(
      identity,
      "check_answerable",
      startedAt,
      "ok",
      matched.map((record) => record.concept.id),
      `三态=${status}，命中 ${matched.length}，缺口 ${missingTerms.length}（0 Token）`,
    );

    return {
      status,
      matched_concepts: matched.map((record) => ({
        id: record.concept.id,
        name: record.concept.name,
      })),
      missing_terms: missingTerms,
      suggestions: buildSuggestions(status, missingTerms),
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

/** 确定性澄清建议（uncovered / partial 必非空；covered 恒空）。 */
function buildSuggestions(
  status: CheckAnswerableStatus,
  missingTerms: readonly string[],
): string[] {
  if (status === "covered" || missingTerms.length === 0) {
    return [];
  }
  const gapText = missingTerms.join("、");
  if (status === "uncovered") {
    return [
      `当前开放知识域中没有检索到与这些关键词相关的已确认概念：${gapText}。`,
      "请先在笔记中沉淀并确认相关概念，或改用已有的概念名称重新提问。",
    ];
  }
  return [
    `本次提问已部分命中，但以下关键词暂无对应已确认概念：${gapText}。`,
    "可补充相关笔记扩大开放范围，或先针对已命中的概念继续追问。",
  ];
}
