import type { AliasGlossaryEntry, PassageSearchQuery } from "@cheeses/shared";
import type { EvidenceRecordRow } from "../../core/collab-evidence-group-ops.js";
import type { RuntimeDocument } from "../../core/read-model.js";
import type { PassageFtsHitRow } from "../../core/sqlite-passage-ops.js";
import { parsePassageQuery, recallAndMergePassages } from "../passages/index.js";

/**
 * v3.7 W3 F2 候选证据召回（UI-R24-01 / UI-R24-05 / AC-R24-02）：
 * - **每起点至多一份独立输入**：起点片段（变更段优先）+ 跨篇按检索名次轮流取的
 *   至多 6 条命中（含自身 ≤9 段）；跨篇检索只用起点短句，同篇邻段与同篇命中一律
 *   不参与检索、不算跨篇、不占名额；无其它文档匹配绝不单独发送；
 * - 程序按句号、逗号、问叹号或换行切正文，去空、去重、按出现顺序取最多 3 条短句，
 *   各查既有原段检索前 10 条命中；候选仅供模型比较，程序绝不按词重合自动归组；
 * - 先按可见性、显式项目与库筛选：显式项目不同的命中剔除；起点无显式项目时不引入
 *   带显式项目的命中（无项目起点不能桥接两个不同显式项目，UI-R22-02）；
 * - **同批严禁混项目**：输入按起点显式项目分组，仅同显式项目（或全部无项目）的起点
 *   可并入同一作业；每作业 ≤20 份输入；
 * - 全部候选映射到**最新观察**的真实 `evidence_records` 片段定位；未登记为片段的命中
 *   一律丢弃，绝不伪造身份；已有组 ID 仅随单元内部携带供程序比对，不进模型消息。
 */

/** 待试验参数（UI-R24-05，变更须经验收重测）。 */
export const EVIDENCE_RECALL_PARAMS = {
  /** 每份输入（每起点）数上限（含自身）。 */
  unitsPerInput: 9,
  /** 每个作业输入份数上限（同显式项目）。 */
  inputsPerJob: 20,
  /** 每条短句检索取前 N 命中。 */
  hitsPerQuery: 10,
  /** 每起点短句数上限。 */
  sentencesPerStart: 3,
  /** 每起点跨篇轮流召回命中上限。 */
  recalledPerStart: 6,
  /** 短句最大长度（超出不作为检索词）。 */
  maxSentenceChars: 80,
} as const;

export interface EvidenceStartRef {
  readonly documentId: string;
  readonly startLine: number;
  readonly endLine: number;
}

export interface EvidenceCandidateUnit {
  readonly evidenceId: string;
  readonly documentId: string;
  readonly sourceSequence: number;
  readonly contentHash: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly rangeHash: string;
  readonly projectScope: string | null;
  /** 送模文本（组合根经实时回读与脱敏装配，绝不落库）。 */
  readonly text: string;
  /** 已有候选组 ID（仅程序内部比对；绝不进模型消息）。 */
  readonly existingGroupIds: readonly string[];
}

/** 一份独立输入：一个起点 + 其候选集（≤9 段；起点恒为首位）。 */
export interface EvidenceStartInput {
  readonly start: EvidenceStartRef;
  readonly startProject: string | null;
  readonly units: readonly EvidenceCandidateUnit[];
}

interface EvidencePassagesEngine {
  iterateFts(matchExpr: string | null): Iterable<PassageFtsHitRow>;
  getById(passageId: string): import("../../core/sqlite-passage-ops.js").PassageIndexRow | null;
}

export interface EvidenceRecallDeps {
  readonly documentsById: ReadonlyMap<string, RuntimeDocument>;
  readonly aliasGlossary: readonly AliasGlossaryEntry[];
  readonly passagesEngine: EvidencePassagesEngine;
  /** 实时回读并脱敏后的范围文本（组合根核验哈希后装配；读取失败即抛错）。 */
  loadRangeText(documentId: string, startLine: number, endLine: number): string;
  getProjectForDocument(documentId: string): string | null;
  isVisible(documentId: string): boolean;
  /**
   * 授权范围核对（召回侧成员级筛选）：候选与起点都必须在当前授权范围内（本机前缀
   * 快照 / 云端快照∩实时白名单）；范围外命中剔除，绝不进入发送载荷。
   */
  inAuthorizedScope(documentId: string): boolean;
  /** 命中定位 → 最新观察真实片段登记；未登记返回 null（丢弃，不伪造身份）。 */
  findEvidenceRecord(
    documentId: string,
    startLine: number,
    endLine: number,
  ): EvidenceRecordRow | null;
  getExistingGroupIds(evidenceIds: readonly string[]): ReadonlyMap<string, readonly string[]>;
}

/** 按句号、逗号、问叹号或换行切正文；去空、去重、按出现顺序返回短句。 */
export function splitIntoSentences(text: string): string[] {
  const parts = text.split(/[。，,？?！!；;…\n\r]/);
  const seen = new Set<string>();
  const sentences: string[] = [];
  for (const part of parts) {
    const sentence = part.trim();
    if (sentence.length < 2 || sentence.length > EVIDENCE_RECALL_PARAMS.maxSentenceChars) continue;
    if (seen.has(sentence)) continue;
    seen.add(sentence);
    sentences.push(sentence);
  }
  return sentences;
}

/**
 * 显式项目兼容判定（UI-R22-02）：双方均显式且不同即冲突；起点无显式项目时不引入
 * 带显式项目的命中（无项目起点不能把冲突两项目桥接成组）；同显式项目或双侧无项目放行。
 */
function projectConflicts(
  start: string | null | undefined,
  hit: string | null | undefined,
): boolean {
  const startExplicit = start != null && start !== "";
  const hitExplicit = hit != null && hit !== "";
  if (startExplicit && hitExplicit) return start !== hit;
  return !startExplicit && hitExplicit;
}

function identityKey(documentId: string, startLine: number, endLine: number): string {
  return `${documentId}#${startLine}-${endLine}`;
}

/** 单元格构建：定位须为最新观察的真实片段登记，未登记返回 null。 */
function buildUnit(
  deps: EvidenceRecallDeps,
  documentId: string,
  startLine: number,
  endLine: number,
): EvidenceCandidateUnit | null {
  const record = deps.findEvidenceRecord(documentId, startLine, endLine);
  if (!record) return null;
  const projectScope = deps.getProjectForDocument(documentId);
  const groupIds = deps.getExistingGroupIds([record.evidence_id]).get(record.evidence_id) ?? [];
  return {
    evidenceId: record.evidence_id,
    documentId,
    sourceSequence: record.source_sequence,
    contentHash: record.content_hash,
    startLine,
    endLine,
    rangeHash: record.range_hash,
    projectScope: projectScope === "" ? null : projectScope,
    text: deps.loadRangeText(documentId, startLine, endLine),
    existingGroupIds: groupIds,
  };
}

interface RankedHit {
  readonly documentId: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly rank: number;
}

/** 单条短句检索：复用既有原段检索内核（评分、别名扩展、去重排序不变）。 */
async function searchSentence(
  deps: EvidenceRecallDeps,
  sentence: string,
  startProject: string | null,
  selfKey: string,
  rankOffset: number,
): Promise<RankedHit[]> {
  const query: PassageSearchQuery = {
    q: sentence,
    limit: EVIDENCE_RECALL_PARAMS.hitsPerQuery,
    tutorial_mode: false,
  };
  const parsed = parsePassageQuery(query.q, query.tutorial_mode);
  // 前置谓词（截断前过滤，fix3）：可见性 + 授权范围 + 显式项目兼容在检索内核内逐候选
  // 判定，范围外/不可见候选不占截断名额（内核经可选谓词扩展，行为向后兼容）。
  const candidatePredicate = (row: PassageFtsHitRow, doc: RuntimeDocument): boolean => {
    if (!deps.isVisible(row.document_id)) return false;
    if (!deps.inAuthorizedScope(row.document_id)) return false;
    const hitProject = row.anchors.project_scope ?? deps.getProjectForDocument(row.document_id);
    return !projectConflicts(startProject, hitProject);
  };
  const { scored } = await recallAndMergePassages({
    documentsById: deps.documentsById,
    aliasGlossary: deps.aliasGlossary,
    passagesEngine: deps.passagesEngine,
    query,
    parsed,
    pageEnd: EVIDENCE_RECALL_PARAMS.hitsPerQuery,
    candidatePredicate,
  });
  const hits: RankedHit[] = [];
  for (const item of scored) {
    const record = item.record;
    if (identityKey(record.document_id, record.start_line, record.end_line) === selfKey) continue;
    hits.push({
      documentId: record.document_id,
      startLine: record.start_line,
      endLine: record.end_line,
      rank: rankOffset + hits.length,
    });
  }
  return hits;
}

/**
 * 单起点独立输入：自身（变更段优先）+ **跨篇**按检索名次轮流取 ≤6 条命中。
 * - 跨篇检索只用**起点范围**的短句（同篇邻段短句绝不参与检索，杜绝借邻段短句
 *   产生跨篇假关联或抢占 6 名额；复核负例回归：第 3 段不得借第 4 段拉入其他文档）；
 * - 同篇其余片段的命中一律剔除（同篇检索结果不算跨篇、不占名额）；
 * - 无任何其它文档匹配 → 整份输入作废（绝不单独发送起点自身）；
 * - 起点无真实片段登记或范围外时整份输入作废（返回 null）。
 */
async function collectInputForStart(
  deps: EvidenceRecallDeps,
  start: EvidenceStartRef,
): Promise<EvidenceStartInput | null> {
  const selfKey = identityKey(start.documentId, start.startLine, start.endLine);
  const startProject = deps.getProjectForDocument(start.documentId) ?? null;
  // 范围核对**先于读取原文**（fix3：范围外起点绝不触发回读，杜绝范围外资料影响
  // 结果或触发 SOURCE_CHANGED 误报；同库隐私负例回归覆盖）。
  if (!deps.inAuthorizedScope(start.documentId)) return null;
  const selfUnit = buildUnit(deps, start.documentId, start.startLine, start.endLine);
  if (!selfUnit) return null;

  // 跨篇检索只用起点短句（同篇邻段不参与检索、不入载荷）。
  const sentences = splitIntoSentences(
    deps.loadRangeText(start.documentId, start.startLine, start.endLine),
  ).slice(0, EVIDENCE_RECALL_PARAMS.sentencesPerStart);

  const perQueryHits: RankedHit[][] = [];
  for (const [index, sentence] of sentences.entries()) {
    perQueryHits.push(await searchSentence(deps, sentence, startProject, selfKey, index * 1000));
  }

  // 跨篇按检索名次轮流取：同篇命中一律剔除（不算跨篇、不占名额），共 6 条。
  const byRank = perQueryHits.flat().sort((a, b) => a.rank - b.rank);
  const docBuckets = new Map<string, RankedHit[]>();
  const seenKeys = new Set<string>();
  for (const hit of byRank) {
    if (hit.documentId === start.documentId) continue;
    const key = identityKey(hit.documentId, hit.startLine, hit.endLine);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const bucket = docBuckets.get(hit.documentId);
    if (bucket) {
      bucket.push(hit);
    } else {
      docBuckets.set(hit.documentId, [hit]);
    }
  }
  const selected: RankedHit[] = [];
  let progressed = true;
  while (selected.length < EVIDENCE_RECALL_PARAMS.recalledPerStart && progressed) {
    progressed = false;
    for (const bucket of docBuckets.values()) {
      const next = bucket.shift();
      if (next) {
        selected.push(next);
        progressed = true;
        if (selected.length >= EVIDENCE_RECALL_PARAMS.recalledPerStart) break;
      }
    }
  }
  // 没有跨篇匹配 → 绝不单独发送起点自身。
  if (selected.length === 0) return null;

  const units: EvidenceCandidateUnit[] = [selfUnit];
  const seenUnits = new Set([selfUnit.evidenceId]);
  for (const hit of selected) {
    const unit = buildUnit(deps, hit.documentId, hit.startLine, hit.endLine);
    if (unit && !seenUnits.has(unit.evidenceId)) {
      seenUnits.add(unit.evidenceId);
      units.push(unit);
    }
  }
  return {
    start,
    startProject,
    units: units.slice(0, EVIDENCE_RECALL_PARAMS.unitsPerInput),
  };
}

/**
 * 起点集合 → 独立输入列表（跨起点按证据编号去重）；起点无真实片段登记或零候选时
 * 整起点跳过。作业分组（同显式项目 + 每作业 ≤20 份）由调用方按 `startProject` 分桶。
 */
export async function buildEvidenceStartInputs(
  deps: EvidenceRecallDeps,
  starts: readonly EvidenceStartRef[],
): Promise<EvidenceStartInput[]> {
  const inputs: EvidenceStartInput[] = [];
  const seenInputs = new Set<string>();
  for (const start of starts) {
    const input = await collectInputForStart(deps, start);
    if (!input) continue;
    const dedupeKey = input.units
      .map((unit) => unit.evidenceId)
      .sort()
      .join("|");
    if (seenInputs.has(dedupeKey)) continue;
    seenInputs.add(dedupeKey);
    inputs.push(input);
  }
  return inputs;
}
