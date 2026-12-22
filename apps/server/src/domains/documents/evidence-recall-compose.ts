import type { AliasGlossaryEntry } from "@cheeses/shared";
import type { EvidenceGroupStore } from "../../core/collab-evidence-group-ops.js";
import { isDocumentVisibleToActor } from "../../core/document-visibility.js";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import { loadCurrentSource } from "../../core/loader-current-source.js";
import { type ParsedPassage, parseDocumentPassages } from "../../core/passage-parser.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import { hashRangeLines } from "./evidence-capture.js";
import type { EvidenceCandidateUnit, EvidenceRecallDeps } from "./evidence-recall.js";

/**
 * v3.7 W3 证据召回依赖的真实装配（运行态组合层；无 HTTP、不读全局活动库）：
 * - 显式项目取自该文档的**当前实况解析**（`parseDocumentPassages`，按内容哈希缓存）；
 * - 范围文本回读走 `loadCurrentSource` 实时源 + 全文哈希与范围哈希双重核验 +
 *   `assertUnchanged`（fix5：返回**真实原句**，显示脱敏移至出站守卫——skip_document
 *   规则须见原文；任何失配抛错，调用方跳过该起点）；
 * - 可见性与 W2 采集同口径：挂载 + 非黑名单 + `isDocumentVisibleToActor`；
 * - 片段定位只认最新观察真实登记（`listLatestEvidenceRecords`），绝不伪造身份；
 * - 已有组 ID 经写入层只读接口查询（仅程序内部比对，不进模型消息）。
 */

const NOOP_ENGINE = {
  iterateFts: function* (): Generator<never> {},
  getById: () => null,
};

export function createEvidenceRecallDeps(deps: {
  readonly store: ReadModelStore;
  readonly libraryRealDir: string;
  readonly groupStore: EvidenceGroupStore;
  /** 授权范围核对（成员级召回筛选；组合根经 scope-check 装配）。 */
  readonly inAuthorizedScope: (documentId: string) => boolean;
}): EvidenceRecallDeps {
  const { store, libraryRealDir, groupStore } = deps;
  const parsedCache = new Map<string, readonly ParsedPassage[]>();

  const parsedPassagesOf = (doc: RuntimeDocument): readonly ParsedPassage[] => {
    const contentHash = doc.document.content_hash ?? doc.document.acknowledged_hash ?? "";
    const key = `${doc.document.id}#${contentHash}`;
    const cached = parsedCache.get(key);
    if (cached) return cached;
    const parsed = parseDocumentPassages({
      documentId: doc.document.id,
      relativePath: doc.document.relative_path,
      contentHash,
      markdown: doc.content_markdown ?? "",
    });
    parsedCache.set(key, parsed);
    return parsed;
  };

  const latestRecordOf = (
    documentId: string,
    startLine: number,
    endLine: number,
  ): (typeof records)[number] | null => {
    const records = groupStore.listLatestEvidenceRecords();
    return (
      records.find(
        (record) =>
          record.document_id === documentId &&
          record.start_line === startLine &&
          record.end_line === endLine,
      ) ?? null
    );
  };

  const isVisible = (documentId: string): boolean => {
    const doc = store.documentsById.get(documentId);
    if (!doc) return false;
    if (doc.document.mount_status !== "mounted" || doc.document.excluded_by_blacklist) return false;
    if (isBlacklistedRelPath(doc.document.relative_path, store.getOntology().ignore_paths)) {
      return false;
    }
    return isDocumentVisibleToActor(doc, undefined, store.getOntology().ignore_paths);
  };

  const recallDeps: EvidenceRecallDeps = {
    documentsById: store.documentsById,
    aliasGlossary: store.getOntology().alias_glossary as readonly AliasGlossaryEntry[],
    passagesEngine: store.passages ?? NOOP_ENGINE,
    loadRangeText: (documentId, startLine, endLine) => {
      const record = latestRecordOf(documentId, startLine, endLine);
      if (!record) throw new Error("EVIDENCE_RECALL_RANGE_UNREGISTERED");
      // 实时源核验：全文哈希 + 范围哈希 + assertUnchanged（扫描与发送之间源变化即失败）。
      const source = loadCurrentSource(libraryRealDir, record.relative_path);
      if (source.hash !== record.content_hash) {
        throw new Error("EVIDENCE_RECALL_SOURCE_CHANGED");
      }
      if (hashRangeLines(source.raw.split("\n"), startLine, endLine) !== record.range_hash) {
        throw new Error("EVIDENCE_RECALL_RANGE_CHANGED");
      }
      source.assertUnchanged();
      const text = source.raw
        .split("\n")
        .slice(startLine - 1, endLine)
        .join("\n");
      // fix5（P0）：返回**真实原句**——显示脱敏（maskForDisplay）会使 skip_document
      // 规则与实际 PII 守卫失明（占位符替换真实姓名后规则永不命中，裸占位符反而
      // 出站）。原文仅存在于本次内存：出站前由编排层按当前策略逐成员守卫实际脱敏，
      // 不落盘、不入日志。
      return text;
    },
    getProjectForDocument: (documentId) => {
      const doc = store.documentsById.get(documentId);
      if (!doc) return null;
      const first = parsedPassagesOf(doc)[0];
      return first?.anchors.project_scope ?? null;
    },
    isVisible,
    inAuthorizedScope: deps.inAuthorizedScope,
    findEvidenceRecord: (documentId, startLine, endLine) =>
      latestRecordOf(documentId, startLine, endLine),
    getExistingGroupIds: (evidenceIds) => {
      const map = new Map<string, string[]>();
      for (const evidenceId of evidenceIds) {
        map.set(evidenceId, groupStore.listGroupIdsForEvidence(evidenceId));
      }
      return map;
    },
  };
  return recallDeps;
}

/** 真实多行范围哈希复算（与 W2 采集同口径；错摘录硬检的组合根实现）。 */
export function createEvidenceRangeVerifier(deps: {
  readonly store: ReadModelStore;
  readonly libraryRealDir: string;
  /** 最新观察片段登记（观察序号复核用；组合根传入 groupStore）。 */
  readonly groupStore: EvidenceGroupStore;
}): (unit: EvidenceCandidateUnit) => boolean {
  const { store, libraryRealDir, groupStore } = deps;
  return (unit: EvidenceCandidateUnit): boolean => {
    try {
      const doc = store.documentsById.get(unit.documentId);
      if (!doc) return false;
      const source = loadCurrentSource(libraryRealDir, doc.document.relative_path);
      if (source.hash !== unit.contentHash) return false;
      if (hashRangeLines(source.raw.split("\n"), unit.startLine, unit.endLine) !== unit.rangeHash) {
        return false;
      }
      // 观察序号复核：成员序号必须是该文档**最新观察**的序号（A→B→A 旧序号拒绝）。
      const record = groupStore
        .listLatestEvidenceRecords()
        .find((row) => row.evidence_id === unit.evidenceId);
      return record != null && record.source_sequence === unit.sourceSequence;
    } catch {
      return false;
    }
  };
}
