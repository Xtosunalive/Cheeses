import { DEFAULT_DOMAIN_ID } from "@cheeses/shared";
import type { ReadModelStore, RuntimeConcept } from "../../core/read-model.js";
import { isActiveCertifiedEdge, normalizeText, peerIdOf, splitSearchTerms } from "./gate-shared.js";

/**
 * v3.0 M22 MCP `search_concepts` 三路确定性召回与加权融合排序（`R10` / `AC-R10-11~12`）：
 * 查前强不变量：输入 `authorized` 已严格经 `McpReadGate.listAuthorizedConcepts()` 过滤，
 * 三路全分支绝不触碰未授权 / pending / invalid / retired 概念，0 泄漏、0 计数污染。
 *
 * 严格三档权重层级（精确 > FTS5 全文 > 域/1 跳邻接结构）：
 * 1. 精确路（350–1500+）：规范化整串或去停用词词元命中名称/别名/标签（含正向与反向包含）；
 * 2. 全文 FTS5 路（最高 280）：中文停用词剥离后调用 SQLite FTS5 BM25 + 正文/要点/二元组覆盖；
 * 3. 结构路（最高 90）：命中的知识域名直达 + 强种子概念的已确认 1 跳邻接（仅两端均授权）与同域加权。
 */

const QUERY_STOPWORDS: ReadonlySet<string> = new Set(
  "介绍一下 介绍下 是什么 什么是 有哪些 怎么用 为什么 的区别 如何做 怎么做 一下 介绍 什么 关于 怎么 怎样 如何 请问 区别 吗 呢 吧 啊 呀 的 了 是 在 有 和 与 或 及 请 帮我 我想 我要 看看 查查 查找 搜索 讲讲 说明 解释 哪些 the a an of is are what how why which who where when does do can tell me please about and or to in on for".split(
    " ",
  ),
);

const EDGE_STRIP_PATTERNS: readonly string[] =
  "介绍一下 介绍下 是什么 什么是 有哪些 怎么用 为什么 的区别 如何做 怎么做 请问 帮我 我想 我要 看看 查查 查找 搜索 讲讲 说明 解释 一下 介绍 什么 关于 怎么 怎样 如何 区别 哪些 吗 呢 吧 啊 呀 的 了".split(
    " ",
  );

const CJK_PARTICLE_SPLIT_RE = /[的和与或及在对把被给从中上下里]+/u;
const CJK_RUN_RE = /[\p{Script=Han}]+/gu;

function stripEdgeStopwords(raw: string): string {
  let current = raw;
  let changed = true;
  while (changed && current.length > 0) {
    changed = false;
    for (const sw of EDGE_STRIP_PATTERNS) {
      if (current.startsWith(sw) && current.length > sw.length) {
        current = current.slice(sw.length);
        changed = true;
      }
      if (current.endsWith(sw) && current.length > sw.length) {
        current = current.slice(0, current.length - sw.length);
        changed = true;
      }
    }
  }
  return current;
}

function extractRecallTerms(query: string): string[] {
  const baseTerms = splitSearchTerms(query);
  const cleaned: string[] = [];
  const seen = new Set<string>();
  const pushTerm = (t: string) => {
    const norm = normalizeText(t);
    if (norm.length === 0 || QUERY_STOPWORDS.has(norm) || seen.has(norm)) return;
    seen.add(norm);
    cleaned.push(norm);
  };

  for (const raw of baseTerms) {
    const stripped = stripEdgeStopwords(raw);
    if (!stripped) continue;
    // 中文长句按高频虚词切分（如「命令队列和块级缓存」→「命令队列」「块级缓存」）
    const subParts = stripped.split(CJK_PARTICLE_SPLIT_RE).map(stripEdgeStopwords).filter(Boolean);
    if (subParts.length > 1) {
      for (const part of subParts) pushTerm(part);
    } else {
      pushTerm(stripped);
    }
  }

  return cleaned.length > 0 ? cleaned : baseTerms;
}

function extractCjkBigrams(text: string): string[] {
  const bigrams = new Set<string>();
  for (const match of text.matchAll(CJK_RUN_RE)) {
    const run = match[0];
    if (run.length < 2) continue;
    for (let i = 0; i < run.length - 1; i++) {
      const bg = run.slice(i, i + 2);
      if (!QUERY_STOPWORDS.has(bg)) bigrams.add(bg);
    }
  }
  return [...bigrams];
}

function scoreExactChannel(
  record: RuntimeConcept,
  rawQuery: string,
  terms: readonly string[],
): number {
  const name = normalizeText(record.concept.name);
  const aliases = record.concept.aliases.map(normalizeText).filter(Boolean);
  const tags = record.concept.tags.map(normalizeText).filter(Boolean);
  let score = 0;

  if (name === rawQuery) score += 1200;
  else if (aliases.includes(rawQuery)) score += 1000;
  else if (tags.includes(rawQuery)) score += 750;

  // 反向整名/别名命中（自然语言问句直接包含概念名，如「请问命令队列怎么防止并发覆盖？」）
  if (name.length >= 2 && rawQuery.includes(name) && name !== rawQuery) {
    score += 650 + Math.min(200, name.length * 25);
  }
  for (const alias of aliases) {
    if (alias.length >= 2 && rawQuery.includes(alias) && alias !== rawQuery) {
      score += 550 + Math.min(160, alias.length * 20);
      break;
    }
  }
  for (const tag of tags) {
    if (tag.length >= 2 && rawQuery.includes(tag) && tag !== rawQuery) {
      score += 360;
      break;
    }
  }

  for (const term of terms) {
    if (name === term) {
      score += 900;
    } else if (aliases.includes(term)) {
      score += 750;
    } else if (tags.includes(term)) {
      score += 550;
    } else if (name.includes(term)) {
      score += 380 + Math.round((term.length / Math.max(name.length, 1)) * 220);
    } else if (aliases.some((a) => a.includes(term))) {
      score += 360;
    } else if (tags.some((t) => t.includes(term))) {
      score += 350;
    }
  }

  return score;
}

function scoreFtsChannel(
  store: ReadModelStore,
  authorized: readonly RuntimeConcept[],
  authorizedById: ReadonlyMap<string, RuntimeConcept>,
  terms: readonly string[],
  rawQuery: string,
): Map<string, number> {
  const scores = new Map<string, number>();
  const addScore = (id: string, delta: number) => {
    const prev = scores.get(id) ?? 0;
    scores.set(id, Math.min(280, prev + delta));
  };

  // 预构造每个已授权概念的规范化全文（同时用于连续子串复核与正文覆盖）
  const bodyById = new Map<string, string>();
  for (const record of authorized) {
    bodyById.set(
      record.concept.id,
      normalizeText(
        [
          record.concept.name,
          ...record.concept.aliases,
          ...record.concept.tags,
          record.concept.summary,
          ...record.concept.key_points,
          ...Object.values(record.concept.properties).map(String),
        ].join(" "),
      ),
    );
  }
  // 单短词查询（未含多词或问句停用词，如「对账引擎」）：防中文 FTS5 逐字拆词误把「结算引擎 + 流水对账」拼成命中
  const isSingleShortTerm = terms.length === 1 && rawQuery === terms[0] && rawQuery.length <= 8;

  // 1) SQLite FTS5 BM25（按 50 条分页翻段，严格经 authorizedById 过滤，绝不泄露未授权概念；
  //    大库未授权概念占满前 50 时继续翻段直至凑足已授权命中或触顶，且 rank 衰减仅按已授权命中序计数，#58）
  const FTS_PAGE_SIZE = 50;
  const FTS_TARGET_AUTHORIZED_HITS = 20;
  const FTS_MAX_PAGES = 20;
  const ftsQueries = [...new Set([...terms, ...(terms.length > 1 ? [terms.join(" ")] : [])])];
  for (const q of ftsQueries) {
    if (q.length < 1) continue;
    try {
      const seenForQuery = new Set<string>();
      let authorizedRank = 0;
      for (let page = 0; page < FTS_MAX_PAGES; page++) {
        const batch = store.matchConceptIdsFts(q, FTS_PAGE_SIZE, page * FTS_PAGE_SIZE);
        for (const hitId of batch) {
          if (seenForQuery.has(hitId) || !authorizedById.has(hitId)) continue;
          if (isSingleShortTerm && !(bodyById.get(hitId) ?? "").includes(q)) {
            continue;
          }
          seenForQuery.add(hitId);
          addScore(hitId, Math.max(45, 145 - authorizedRank * 8));
          authorizedRank += 1;
          if (authorizedRank >= FTS_TARGET_AUTHORIZED_HITS) break;
        }
        if (authorizedRank >= FTS_TARGET_AUTHORIZED_HITS || batch.length < FTS_PAGE_SIZE) {
          break;
        }
      }
    } catch {
      // FTS5 特殊符号异常时降级至下方确定性全文词元打分，绝不崩溃
    }
  }

  // 2) 确定性正文/摘要/要点覆盖 + 多词自然语言问句中文二元组软覆盖
  const joinedTerms = terms.join(" ");
  const queryBigrams = extractCjkBigrams(joinedTerms);
  const latinTokens = [...joinedTerms.matchAll(/[a-z0-9_]+/g)].map((m) => m[0]);
  const minBigramHits = Math.max(2, Math.ceil(queryBigrams.length * 0.5));

  for (const record of authorized) {
    const body = bodyById.get(record.concept.id) ?? "";
    let termHits = 0;
    for (const term of terms) {
      if (body.includes(term)) termHits += 1;
    }
    if (termHits > 0) {
      const coverage = termHits / Math.max(terms.length, 1);
      // 范围 55..130：高于结构路天花板 90，且与 FTS5 BM25（最高 145）相加 ≤275 不触顶 280，保留 BM25 序差
      addScore(record.concept.id, Math.round(55 + coverage * 75));
      continue;
    }
    if (rawQuery.length >= 2 && body.includes(rawQuery)) {
      addScore(record.concept.id, 130);
      continue;
    }
    if (
      !isSingleShortTerm &&
      queryBigrams.length >= 2 &&
      latinTokens.every((tok) => body.includes(tok))
    ) {
      let bgHits = 0;
      for (const bg of queryBigrams) {
        if (body.includes(bg)) bgHits += 1;
      }
      if (bgHits >= minBigramHits) {
        const bgRatio = bgHits / queryBigrams.length;
        addScore(record.concept.id, Math.min(95, Math.round(35 + bgRatio * 60)));
      }
    }
  }

  return scores;
}

export function recallAuthorizedConcepts(
  store: ReadModelStore,
  authorized: readonly RuntimeConcept[],
  query: string,
): RuntimeConcept[] {
  const rawQuery = normalizeText(query);
  const terms = extractRecallTerms(query);
  if (rawQuery.length === 0 || terms.length === 0 || authorized.length === 0) {
    return [];
  }

  const authorizedById = new Map(authorized.map((record) => [record.concept.id, record]));

  // 路 1：精确（名 / 别名 / 标签）
  const exactScores = new Map<string, number>();
  for (const record of authorized) {
    const exact = scoreExactChannel(record, rawQuery, terms);
    if (exact > 0) {
      exactScores.set(record.concept.id, exact);
    }
  }

  // 路 2：FTS5 全文 + BM25 / 中文停用词剥离覆盖
  const ftsScores = scoreFtsChannel(store, authorized, authorizedById, terms, rawQuery);

  // 路 3：结构（知识域名命中 + 强种子已确认 1 跳邻接 + 同域亲和，分值恒低于前两路）
  const structScores = new Map<string, number>();
  const addStruct = (id: string, delta: number) => {
    const prev = structScores.get(id) ?? 0;
    structScores.set(id, Math.min(90, prev + delta));
  };

  // 3a) 显式命中授权知识域名称（如问句提及某业务域）
  const matchedDomainIds = new Set<string>();
  for (const domain of store.getOntology().domains) {
    if (domain.id === DEFAULT_DOMAIN_ID) continue;
    const dName = normalizeText(domain.name);
    if (
      dName.length >= 2 &&
      (rawQuery.includes(dName) || terms.some((t) => dName.includes(t) || t.includes(dName)))
    ) {
      matchedDomainIds.add(domain.id);
    }
  }
  if (matchedDomainIds.size > 0) {
    for (const record of authorized) {
      if (record.concept.domain_ids.some((id) => matchedDomainIds.has(id))) {
        addStruct(record.concept.id, 60);
      }
    }
  }

  // 3b) 强种子概念的已确认 1 跳邻接扩展与同域加权（仅限 authorizedById 内节点）
  const seeds = authorized
    .map((r) => ({
      record: r,
      base: (exactScores.get(r.concept.id) ?? 0) + (ftsScores.get(r.concept.id) ?? 0),
    }))
    .filter((entry) => entry.base > 0)
    .sort((a, b) => b.base - a.base)
    .slice(0, 5);

  const seedDomains = new Set<string>();
  seeds.forEach(({ record, base }, idx) => {
    for (const d of record.concept.domain_ids) {
      if (d !== DEFAULT_DOMAIN_ID) seedDomains.add(d);
    }
    const edgeBonus = Math.max(25, 55 - idx * 8);
    for (const rel of store.getRelationsForConcept(record.concept.id)) {
      if (!isActiveCertifiedEdge(rel)) continue;
      const peerId = peerIdOf(rel, record.concept.id);
      if (!authorizedById.has(peerId)) continue;
      const peerHasDirect = (exactScores.get(peerId) ?? 0) + (ftsScores.get(peerId) ?? 0) > 0;
      if (peerHasDirect || base >= 350) {
        addStruct(peerId, edgeBonus);
      }
    }
  });

  if (seedDomains.size > 0) {
    for (const record of authorized) {
      const hasLexical =
        (exactScores.get(record.concept.id) ?? 0) + (ftsScores.get(record.concept.id) ?? 0) > 0;
      if (hasLexical && record.concept.domain_ids.some((d) => seedDomains.has(d))) {
        addStruct(record.concept.id, 18);
      }
    }
  }

  // 融合排序：总分降序（精确 > FTS5 > 结构），同分按名称字典序稳定输出
  return authorized
    .map((record) => {
      const id = record.concept.id;
      const totalScore =
        (exactScores.get(id) ?? 0) + (ftsScores.get(id) ?? 0) + (structScores.get(id) ?? 0);
      return { record, totalScore };
    })
    .filter((entry) => entry.totalScore > 0)
    .sort((a, b) =>
      b.totalScore !== a.totalScore
        ? b.totalScore - a.totalScore
        : a.record.concept.name.localeCompare(b.record.concept.name),
    )
    .map((entry) => entry.record);
}
