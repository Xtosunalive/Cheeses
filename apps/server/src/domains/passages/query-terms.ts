import { normalizeTerm } from "@cheeses/shared";
import { buildFtsMatchExpression, segmentTextForFts } from "../../core/sqlite-fts.js";

/**
 * 原段取材查询词解析、精确编号/版本识别与 FTS 表达式构造。
 */
const TUTORIAL_QUERY_RE = /(教程|入门|指南|怎么用|步骤|tutorial|guide)/i;
const EXACT_CODE_RE = /^[A-Za-zＰ-Ｚａ-ｚ]+[0-9０-９]+[A-Za-z0-9Ｐ-Ｚａ-ｚ０-９_-]*$/u;
const EXACT_VERSION_RE = /^(?:[vV]?\d+\.\d+\.\d+|[vV]\d+\.\d+)$/;
const CJK_SEQ_RE = /[\u4e00-\u9fff]{2,}/g;

export interface ParsedPassageQuery {
  readonly rawTerms: readonly string[];
  readonly exactTokens: readonly string[];
  readonly strictExpr: string;
  readonly bigrams: readonly string[];
  readonly relaxedExpr: string;
  readonly isTutorialQuery: boolean;
}

export function extractCjkBigrams(text: string): string[] {
  const bigrams = new Set<string>();
  for (const match of text.matchAll(CJK_SEQ_RE)) {
    const seq = match[0];
    for (let i = 0; i < seq.length - 1; i++) {
      bigrams.add(seq.slice(i, i + 2));
    }
  }
  return [...bigrams];
}

export function buildRelaxedOrExpr(bigrams: readonly string[]): string {
  const clauses = bigrams
    .map((bg) => {
      const seg = segmentTextForFts(bg)
        .split(/\s+/)
        .filter((t) => t.length > 0)
        .map((t) => `"${t.replaceAll('"', '""')}"`)
        .join(" ");
      return seg ? `(${seg})` : "";
    })
    .filter((c) => c.length > 0);
  return clauses.join(" OR ");
}

export function parsePassageQuery(q: string, tutorialMode: boolean): ParsedPassageQuery {
  const rawTerms = q
    .trim()
    .split(/\s+/)
    .map((t) => normalizeTerm(t))
    .filter((t) => t.length > 0);
  const exactTokens = rawTerms.filter((t) => EXACT_CODE_RE.test(t) || EXACT_VERSION_RE.test(t));

  // 精确编号/版本不带 * 通配，避免 P180 / 1.12.50 与 P18 / 1.12.5 误混
  const strictExpr =
    exactTokens.length > 0
      ? rawTerms
          .map((t) => `"${segmentTextForFts(t).replaceAll('"', '""')}"`)
          .filter((t) => t !== '""')
          .join(" ")
      : buildFtsMatchExpression(q);

  const bigrams = extractCjkBigrams(normalizeTerm(q));
  const relaxedExpr =
    bigrams.length >= 2 && exactTokens.length === 0 ? buildRelaxedOrExpr(bigrams) : "";

  return {
    rawTerms,
    exactTokens,
    strictExpr,
    bigrams,
    relaxedExpr,
    isTutorialQuery: tutorialMode || TUTORIAL_QUERY_RE.test(q),
  };
}
