/**
 * v3.7 W5 建模取材的肯定准入纯函数（零 IO、零写死行业/样本词，只收有限句法结构）：
 * - 任务侧语法（全部分句 100% 消费）：恰两个分句 = 完整对象短句 + 求询分句；求询分句
 *   必须完全匹配「求询动词前缀 + 操作短语 + 时间助词 +（的）+ 结果名词 + 句终句号」，
 *   疑问尾缀/第二个意向/其他段落一律不合格——未知结构退人工；
 * - 候选侧语法：已验哈希范围内去结构标记后必须恰一条完整句（不得裁剪偷发）；该句 =
 *   对象短句（与任务逐字相同，仅允许封闭尾缀）+ 零附加前缀的操作分句 + 时间助词 +
 *   试验段（明确已做次数）+（可选）单一观察结果分句（封闭的频率/序次/结果极性标记，
 *   覆盖重试、失败观察与不同计数法），次数经数字归一后两端一致，操作短语全文唯一；
 * - 相邻段语境核验拆至 evidence-supplement-context.ts（判定只在本机，发送仍仅完整原段）。
 */

import { followingParagraphsIndependent } from "./evidence-supplement-context.js";

/** 补料短编号固定前缀（单任务单段恒为 H1；编号只在授权范围内可查回）。 */
export const DISCOVERY_SUPPLEMENT_SHORT_ID = "H1";

/** 窄匹配参数（待试验参数；变更须按验收重测）。 */
const SUPPLEMENT_MATCH_PARAMS = {
  /** 操作短语最小长度（任务与候选两端取同一连续字串）。 */
  minOperationChars: 4,
  /** 试验段与观察结果分句的最大长度（结果句短：单纯的实测陈述）。 */
  maxTrialChars: 32,
  maxResultChars: 32,
  /** 相邻段词面重叠判定（与对象/操作的最长公共字串 ≥ 该值视为关系不确定）。 */
  minContextOverlapChars: 2,
} as const;

/**
 * 封闭类句法线索（产品语法的有限集合，非测试样本字串；变更须按验收重测）：
 * 任务要复用某操作的效果才补料；候选观察结果只收事实（频率/序次/结果极性标记，
 * 结果级否定是合法观察）；相邻段以指代/承接词开头视为与上文相关。
 */
const CAUSE_SEEK_CUES: readonly string[] = [
  "原因",
  "为什么",
  "为啥",
  "为何",
  "什么导致",
  "何种原因",
];
const RESULT_NOUNS: readonly string[] = ["结果", "效果", "情况", "表现"];
/** 任务侧操作意向前缀的求询动词（剥离后必须零残留，地点/主语等残留即不合格）。 */
const SEEK_VERB_CUES: readonly string[] = [
  "希望",
  "需要",
  "想要",
  "尝试",
  "试图",
  "验证",
  "复核",
  "复现",
  "重现",
  "确认",
  "了解",
  "看看",
  "知道",
  "想",
  "再",
  "要",
  "查",
  "看",
];
const AFTER_PARTICLES: readonly string[] = ["之后", "以后", "过后", "后"];
/** 候选对象短句允许的轻微尾缀（完整匹配的唯一豁免边界）。 */
const OBJECT_SUFFIXES: readonly string[] = ["的问题", "的情况"];
const TRIAL_COUNT_PATTERN =
  /[0-9０-９一二两三四五六七八九十百]+\s*[次回轮遍]|每[次回轮]|屡次|反复|多次|几[次回轮]|又试|再试/;
const TRIAL_COUNT_GLOBAL =
  /[0-9０-９一二两三四五六七八九十百]+\s*[次回轮遍]|每[次回轮]|屡次|反复|多次|几[次回轮]|又试|再试/g;
/** 序次/频次标记（序数与「每」计数是观察的枚举口径，不参与总数一致性比较）。 */
const ORDINAL_PREFIX_RE = /(?:第|每)\s*[0-9０-９一二两三四五六七八九十百]+\s*[次回轮遍]/;
/**
 * 观察结果标记（封闭的频率/序次/结果极性词类）：结果分句必须含其一才是单纯的实测
 * 陈述——纯计数、原因判定、计划、指令都无标记即拒绝（不做黑名单枚举）。
 */
const OBSERVATION_MARKER_RE =
  /每|均|皆|都|全部|全都|全数|第\s*[0-9０-９一二两三四五六七八九十百]+\s*[次回轮遍]|又|再|仍|依然|依旧|没有|未|并未|并没有|成功|失败|生效|失效|正常|异常|一致|相同|不成立|多出|少出|出现|消失|复现/;

/** 中文数字/阿拉伯数字计数归一（「十次」与「10次」同值；不定数返回 null）。 */
function normalizeCountNumber(raw: string): number | null {
  const digits = raw.match(/[0-9０-９]+/);
  if (digits) {
    return Number(
      digits[0].replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)),
    );
  }
  const unit = raw.match(/[次回轮遍]/);
  const body = raw.replace(/\s+/g, "").slice(0, unit ? unit.index : undefined);
  if (!body || /^[几屡多]/.test(body)) return null;
  if (/^[0-9]+$/.test(body)) return Number(body);
  const digitMap: Record<string, number> = {
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  };
  if (body === "十") return 10;
  if (body === "百") return 100;
  const parts = body.match(/^(十|([一二两三四五六七八九])?十)?([一二两三四五六七八九])?$/);
  if (!parts) return null;
  return (
    (parts[2] ? (digitMap[parts[2]] ?? 0) : parts[1] ? 1 : 0) * 10 +
    (parts[3] ? (digitMap[parts[3]] ?? 0) : 0)
  );
}

/** 去除 YAML frontmatter、ATX 标题与围栏代码，仅保留正文散文（勿匹配 YAML/标题）。 */
export function proseBodyOf(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let checkedLeadingFence = false;
  let inFrontmatter = false;
  let inCodeFence = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!checkedLeadingFence) {
      checkedLeadingFence = true;
      if (trimmed === "---") {
        inFrontmatter = true;
        continue;
      }
    }
    if (inFrontmatter) {
      if (trimmed === "---") inFrontmatter = false;
      continue;
    }
    if (/^(```|~~~)/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    if (/^#{1,6}\s+/.test(trimmed)) continue;
    out.push(line);
  }
  return out.join("\n");
}

/** 句级切分（与召回同字符类，保留位置与重复，供逐位置结构判定）。 */
function splitProseSentences(prose: string): string[] {
  return prose
    .split(/[。，,？?！!；;…\n\r]/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2);
}

/** 完整句切分（保留句终标点语义：材料句必须以陈述句号收尾）。 */
function splitFullSentences(prose: string): string[] {
  return prose
    .split(/(?<=[。！？!?])/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2);
}

/** 句内分句（逗号/分号层；对象短句与操作分句的定位边界）。 */
function splitClauses(sentence: string): string[] {
  return sentence
    .split(/[，,；;]/)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2);
}

/** 任务侧分析：正文句组（分句级供召回）与「询问原因」判定。 */
export interface SupplementTaskAnalysis {
  readonly proseSentences: readonly string[];
  readonly fullSentences: readonly string[];
  readonly causeSeeking: boolean;
}

export function analyzeSupplementTask(taskText: string): SupplementTaskAnalysis {
  const prose = proseBodyOf(taskText);
  const proseSentences = splitProseSentences(prose);
  const causeSeeking = proseSentences.some((sentence) =>
    CAUSE_SEEK_CUES.some((cue) => sentence.includes(cue)),
  );
  return { proseSentences, fullSentences: splitFullSentences(prose), causeSeeking };
}

/** 剥离操作短语前的求询动词前缀（贪心最长优先），得到两端一致的操作短语。 */
function stripSeekPrefix(text: string): string {
  let out = text.trim();
  let changed = true;
  while (changed) {
    changed = false;
    for (const cue of SEEK_VERB_CUES) {
      if (out.startsWith(cue)) {
        out = out.slice(cue.length).trim();
        changed = true;
      }
    }
  }
  return out;
}

/** 剥离候选对象短句的轻微尾缀（仅封闭集合内一种），得到完整比较形态。 */
function stripObjectSuffix(clause: string): string {
  for (const suffix of OBJECT_SUFFIXES) {
    if (clause.endsWith(suffix)) return clause.slice(0, -suffix.length).trim();
  }
  return clause;
}

function stripSentenceEnd(clause: string): string {
  return clause.replace(/[。]+$/, "").trim();
}

/** 试验计数归一集合（序数/「每」计数是枚举口径，不参与总数一致性）。 */
function collectTotalCounts(text: string): number[] {
  return [...text.matchAll(TRIAL_COUNT_GLOBAL)]
    .filter((match) => !ORDINAL_PREFIX_RE.test(match[0]))
    .map((match) => normalizeCountNumber(match[0]))
    .filter((count): count is number => count != null);
}

/**
 * 任务求询分句的完整解析：整体匹配「求询动词前缀 + 操作短语 + 时间助词 +（的）+
 * 结果名词」（以句号为界零尾缀残留）；返回操作短语与任务侧计数。地点/他人主语等
 * 残留会混入操作短语，使其不可能与任何候选操作分句逐字两端一致（候选侧零附加前缀
 * 硬门），结构上等效退人工；疑问尾缀（如「结果如何」）直接不合格。
 */
function parseOperationIntent(
  clause: string,
  objectClause: string,
): { readonly operation: string; readonly taskCounts: readonly number[] } | null {
  const body = stripSentenceEnd(clause);
  for (const particle of AFTER_PARTICLES) {
    const at = body.indexOf(particle);
    if (at <= 0) continue;
    const operation = stripSeekPrefix(body.slice(0, at));
    if (operation.length < SUPPLEMENT_MATCH_PARAMS.minOperationChars) continue;
    if (operation === objectClause) continue;
    const after = body.slice(at + particle.length);
    // 结构助词「的」是时间助词与结果名词之间的唯一允许连接（「…之后的结果」）。
    const afterBody = after.startsWith("的") ? after.slice(1) : after;
    const noun = RESULT_NOUNS.find((candidate) => afterBody.startsWith(candidate));
    if (!noun) continue;
    const tail = afterBody.slice(noun.length);
    if (tail.length > 0) continue;
    return { operation, taskCounts: collectTotalCounts(body) };
  }
  return null;
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

export interface SupplementQualification {
  readonly objectClause: string;
  readonly operationPhrase: string;
}

/**
 * 肯定准入判定（纯函数）：范围内恰一完整句 + 任务恰两分句全消费 + 候选完整试验结构
 * （对象逐字相同、零前缀操作、明确计数、观察标记、次数一致、操作全文唯一）+ 相邻段
 * 语境核验（相关/不确定段退回，独立段不拦）。不合格返回 null。
 */
export function qualifySupplementCandidate(input: {
  readonly taskAnalysis: SupplementTaskAnalysis;
  /** 已验哈希片段的完整范围原文（范围内除主句外还有其他句一律拒绝）。 */
  readonly candidateText: string;
  /** 同一已验哈希文件中该范围之后的全部相邻段原文（省略视为无相邻段）。 */
  readonly followingContext?: string;
}): SupplementQualification | null {
  if (input.taskAnalysis.causeSeeking) return null;
  return qualifyTaskCandidate(
    input.taskAnalysis.fullSentences,
    input.candidateText,
    input.followingContext ?? "",
  );
}

function qualifyTaskCandidate(
  taskSentences: readonly string[],
  candidateText: string,
  followingContext: string,
): SupplementQualification | null {
  const taskClauses = taskSentences.flatMap((sentence) => splitClauses(sentence));
  // 任务语法：全部分句 100% 消费——恰两个分句（对象 + 求询），多一段即退人工。
  if (taskClauses.length !== 2) return null;
  const objectClause = stripObjectSuffix(stripSentenceEnd(taskClauses[0]!));
  if (objectClause.length < 2) return null;
  const intent = parseOperationIntent(taskClauses[1]!, objectClause);
  if (!intent) return null;
  return qualifyCandidateStructure(
    candidateText,
    followingContext,
    objectClause,
    intent.operation,
    intent.taskCounts,
  );
}

function qualifyCandidateStructure(
  candidateText: string,
  followingContext: string,
  objectClause: string,
  operation: string,
  taskCounts: readonly number[],
): SupplementQualification | null {
  const prose = proseBodyOf(candidateText);
  const candidateSentences = splitFullSentences(prose);
  // 范围严格单句：除主句还有其他句或内容一律不给（不能裁剪偷发）。
  if (candidateSentences.length !== 1) return null;
  const materialSentence = candidateSentences[0]!;
  if (!materialSentence.endsWith("。")) return null;
  if (/[「『“”'"』」]/.test(materialSentence)) return null;
  if (/[？！?!]/.test(materialSentence)) return null;
  const clauses = splitClauses(materialSentence);
  if (clauses.length < 2 || clauses.length > 3) return null;
  // 对象短句完整匹配：首分句剥轻微尾缀后与任务逐字相同（不命中子地点/后半段）。
  if (stripObjectSuffix(stripSentenceEnd(clauses[0]!)) !== objectClause) return null;
  // 操作分句零附加前缀：必须以操作短语开头（地点/换对象等任何前缀都不合格）。
  const opClause = clauses[1]!;
  if (!opClause.startsWith(operation)) return null;
  if (countOccurrences(prose, operation) !== 1) return null;
  const afterOp = opClause.slice(operation.length);
  const particle = AFTER_PARTICLES.find((candidate) => afterOp.startsWith(candidate));
  if (!particle) return null;
  const trial = afterOp.slice(particle.length);
  if (trial.length === 0 || trial.length > SUPPLEMENT_MATCH_PARAMS.maxTrialChars) return null;
  const resultClause = clauses.length === 3 ? clauses[2]! : null;
  if (resultClause != null) {
    if (resultClause.length > SUPPLEMENT_MATCH_PARAMS.maxResultChars) return null;
    // 观察结果必须是单纯实测陈述：含频率/序次/结果极性标记，且不再开新的时间结构。
    if (!OBSERVATION_MARKER_RE.test(resultClause)) return null;
    if (AFTER_PARTICLES.some((candidate) => resultClause.includes(candidate))) return null;
  } else {
    // 两分句形态：计数后同分句内的剩余必须自带观察标记（纯计数不合格）。
    const residual = trial.replace(TRIAL_COUNT_GLOBAL, "").trim();
    if (!OBSERVATION_MARKER_RE.test(residual)) return null;
  }
  // 明确已做次数：操作分句（含计数内嵌于操作短语）或结果分句必须出现试验计数。
  const hasCount =
    TRIAL_COUNT_PATTERN.test(opClause) ||
    (resultClause != null && TRIAL_COUNT_PATTERN.test(resultClause));
  if (!hasCount) return null;
  // 次数一致：候选试验总数归一后互相同一致，且与任务侧计数（若有）一致；
  // 序数/「每」计数是枚举口径不参与总数；双侧都不定数（如「反复」+逐次枚举）放行。
  const candidateTotals = [
    ...collectTotalCounts(opClause.slice(operation.length)),
    ...(resultClause != null ? collectTotalCounts(resultClause) : []),
  ];
  if (taskCounts.length > 0 && candidateTotals.length === 0) return null;
  const expected = taskCounts.length > 0 ? taskCounts : candidateTotals;
  if (!expected.every((count) => count === candidateTotals[0])) return null;
  // 相邻段语境（同一已验哈希文件、范围之后）：相关或不确定的段落整段退回人工对读。
  if (!followingParagraphsIndependent(followingContext, objectClause, operation)) return null;
  return { objectClause, operationPhrase: operation };
}
