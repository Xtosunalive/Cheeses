import type { LlmDiscoveryOutput } from "./prompt-fence.js";

/**
 * v3.7 W5 返修三：携带历史补料的出站确定性核验（缓存/聚类/持久化之前执行；纯函数）：
 * - 模型输出过 Schema 后、在写入块缓存、参与归并聚类与落库之前，对**含历史出站**的
 *   块逐候选核验：概念名、摘要、每条要点、每个属性键值、关系端点与理由、归并成员与
 *   理由，都必须得到**当前笔记原文连续、同序**的逐字支持——字段值整段必须是原文中
 *   一段连续子串，且起止都落在原句边界（句读/括引/空白）上：按标点切段再逐段查重的
 *   旧口径不充分（分散文字颠倒拼接、砍掉「想」把疑问拼成实测、掐尾断章都能骗过），
 *   本口径下重组、断章取义、把疑问中的操作拼成实测结果一律无据；属性/关系/归并的
 *   端点关联另需**整体原句共同支持**（键值、端点或成员同落一句；仅各词分别出现不认
 *   定关联），无从证实时保守丢弃（绝不凭一条真实引文放行其他推论）；
 * - 只丢弃候选，绝不改写：丢弃后剩余结构仍是同一 Schema 的合法输出（可为三个空数组
 *   ——已获准 H1 任务只有提问时历史给不出当前陈述，输出即空数组）；
 * - 丢弃动作落审计（不静默）；结构错误（Schema 不合）不经过本函数，仍走既有回喂
 *   重试与作废语义；无历史补料的块不调用本函数（既有行为零变化）。
 */

/**
 * 原句边界字符类（句读/括引/空白）：字段的连续逐字支持必须起止于边界，防止句中
 * 拼贴与断章取义；连续空白归一为单个换行（版面噪音不是证据，换行本身是边界）。
 */
const GROUND_BOUNDARY_CLASS = "\\s，。、；：！？!?.,;:()（）\\[\\]【】「」『』《》<>—…·\"'“”‘’";
const GROUND_BOUNDARY_RE = new RegExp(`[${GROUND_BOUNDARY_CLASS}]`);
/** 整体原句切分（句终标点与换行为句界；逗号分句同属一句——句内拼接由边界对齐把关）。 */
const GROUND_SENTENCE_SPLIT_RE = /[。！？!?\n]+/;
/** 空白归一（空格/制表/换行 → 单个换行边界；首尾裁去）。 */
const WHITESPACE_RUN_RE = /\s+/g;

function normalizeGroundText(text: string): string {
  return text.replace(WHITESPACE_RUN_RE, "\n").trim();
}

/**
 * 连续同序 + 句界对齐的逐字支持：字段归一后必须整段出现在原文归一文本中，且命中
 * 位置的前一字符与后一字符都是边界（原文首尾即边界）；多处命中时任一处对齐即有据。
 */
function hasAlignedVerbatimSpan(value: string, corpus: string): boolean {
  const needle = normalizeGroundText(value);
  const haystack = normalizeGroundText(corpus);
  if (needle.length === 0) return false;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return false;
    const end = at + needle.length;
    const alignedStart = at === 0 || GROUND_BOUNDARY_RE.test(haystack[at - 1]!);
    const alignedEnd = end === haystack.length || GROUND_BOUNDARY_RE.test(haystack[end]!);
    if (alignedStart && alignedEnd) return true;
    from = at + 1;
  }
}

/**
 * 整体原句共同支持：全部条目（按句终切分的同一句内）共同落在当前原文的某一句中；
 * 仅各词分别出现不认定关联（无从证实时保守丢弃）。
 */
function supportedBySharedSentence(items: readonly string[], corpus: string): boolean {
  const wanted = items.map(normalizeGroundText).filter((item) => item.length > 0);
  if (wanted.length === 0) return false;
  return normalizeGroundText(corpus)
    .split(GROUND_SENTENCE_SPLIT_RE)
    .some((sentence) => sentence.length > 0 && wanted.every((item) => sentence.includes(item)));
}

function isConceptGrounded(
  concept: LlmDiscoveryOutput["concepts"][number],
  corpus: string,
): boolean {
  if (!hasAlignedVerbatimSpan(concept.name, corpus)) return false;
  if (!hasAlignedVerbatimSpan(concept.summary, corpus)) return false;
  if (!concept.key_points.every((point) => hasAlignedVerbatimSpan(point, corpus))) return false;
  for (const [key, value] of Object.entries(concept.properties)) {
    if (!hasAlignedVerbatimSpan(key, corpus)) return false;
    if (!hasAlignedVerbatimSpan(String(value), corpus)) return false;
    // 属性关联需整体原句支持：键与值同落一句，仅分别出现不认定。
    if (!supportedBySharedSentence([key, String(value)], corpus)) return false;
  }
  return true;
}

export interface HistoryGroundingResult {
  /** 仅保留逐字有据候选后的输出（同一 Schema 形态；可为三个空数组）。 */
  readonly output: LlmDiscoveryOutput;
  readonly droppedConcepts: number;
  readonly droppedRelations: number;
  readonly droppedClusters: number;
}

export function groundDiscoveryOutputForHistory(
  output: LlmDiscoveryOutput,
  currentText: string,
): HistoryGroundingResult {
  const concepts = output.concepts.filter((concept) => isConceptGrounded(concept, currentText));
  const relations = output.relations.filter(
    (relation) =>
      hasAlignedVerbatimSpan(relation.source_name, currentText) &&
      hasAlignedVerbatimSpan(relation.target_name, currentText) &&
      hasAlignedVerbatimSpan(relation.rationale, currentText) &&
      // 关联需整体原句支持：两端点同落一句，仅各词分别出现不认定。
      supportedBySharedSentence([relation.source_name, relation.target_name], currentText),
  );
  const clusters = output.clusters.filter(
    (cluster) =>
      hasAlignedVerbatimSpan(cluster.primary_name, currentText) &&
      cluster.member_names.every((name) => hasAlignedVerbatimSpan(name, currentText)) &&
      hasAlignedVerbatimSpan(cluster.rationale, currentText) &&
      // 归并关联需整体原句支持：主词与全部成员同落一句。
      supportedBySharedSentence([cluster.primary_name, ...cluster.member_names], currentText),
  );
  return {
    output: { concepts, relations, clusters },
    droppedConcepts: output.concepts.length - concepts.length,
    droppedRelations: output.relations.length - relations.length,
    droppedClusters: output.clusters.length - clusters.length,
  };
}
