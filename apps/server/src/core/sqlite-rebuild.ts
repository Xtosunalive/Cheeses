import {
  type AutoCleanedRelation,
  type DecisionEntry,
  type OntologyFile,
  type PendingConcept,
  type WikilinkOccurrence,
  normalizeTerm,
} from "@cheeses/shared";
import type {
  ReadModelMeta,
  RebuildFromDiskOptions,
  RebuildFromDiskResult,
  RuntimeConcept,
  RuntimeDocument,
  RuntimeRelation,
} from "./read-model.js";
import type { SqliteIndexEngine } from "./sqlite-engine.js";
import { loadDiskTruthSnapshot } from "./sqlite-truth-loader.js";

/**
 * `SqliteFtsReadModelStore.rebuildFromDisk` 核心编排（从 `sqlite-store.ts` 拆出，保持主类 ≤ 400 行）：
 * - 重建前快照同 `content_hash` 文档的 `wikilinks`，消除扫盘/监听窗口期无锁读（如 wakeup）
 *   短暂读到 `wikilinks: []` 的竞态回归；
 * - 概念先入池再补全文档投影（enricher 直收 `content_markdown`），确保 `rebuild-index`
 *   完整保留基于 `match_tags` 的逻辑知识域与策略门禁列（`ai_batch_allowed / mcp_accessible`）投影；
 * - 收尾按契约 06 §5.3 剔除已被确认/驳回的过期 `llm_discovery` 候选。
 */

export interface RebuildStoreHost {
  readonly libraryRealDir: string;
  readonly getDefaultOwnerUserId?: () => string | null;
  readonly engine: SqliteIndexEngine;
  readonly documentsById: Map<string, RuntimeDocument>;
  readonly conceptsById: Map<string, RuntimeConcept>;
  readonly pendingConcepts: Map<string, PendingConcept>;
  readonly relationsById: Map<string, RuntimeRelation>;
  readonly meta: ReadModelMeta;
  setSnapshotState(ontology: OntologyFile, decisions: DecisionEntry[]): void;
  enrichDocument(doc: RuntimeDocument): RuntimeDocument;
  enrichConcept(record: RuntimeConcept): RuntimeConcept;
}

function pruneSupersededLlmPendings(
  engine: SqliteIndexEngine,
  conceptsById: ReadonlyMap<string, RuntimeConcept>,
  decisions: readonly DecisionEntry[],
): void {
  const certifiedNorms = new Set<string>();
  for (const rec of conceptsById.values()) {
    if (rec.concept.certification !== "certified") {
      continue;
    }
    certifiedNorms.add(normalizeTerm(rec.concept.name));
    for (const alias of rec.concept.aliases) {
      const norm = normalizeTerm(alias);
      if (norm.length > 0) {
        certifiedNorms.add(norm);
      }
    }
  }
  const rejectedNorms = new Set<string>();
  for (const entry of decisions) {
    if (entry.kind === "concept" && entry.fingerprint.startsWith("concept:")) {
      rejectedNorms.add(entry.fingerprint.slice("concept:".length));
    }
  }
  engine.pruneSupersededLlmPendings(certifiedNorms, rejectedNorms);
}

export async function runRebuildFromDisk(
  host: RebuildStoreHost,
  options?: RebuildFromDiskOptions,
): Promise<RebuildFromDiskResult> {
  const previousConcepts = [...host.conceptsById.values()].map((rec) => ({
    id: rec.concept.id,
    note_path: rec.concept.note_path,
  }));
  // 按 (document_id, content_hash) 快照已有 wikilinks，消除扫盘中途无锁读竞态；
  // 同步快照已有 PII 标记（内存优先 + SQLite 兜底），确保关闭检测或重启后已有 PII 标记保留。
  const previousWikilinks = new Map<string, WikilinkOccurrence[]>();
  const previousPiiMarks = host.engine.readDocumentPiiMarks();
  for (const [id, runtimeDoc] of host.documentsById) {
    if (runtimeDoc.wikilinks.length > 0) {
      previousWikilinks.set(`${id}:${runtimeDoc.document.content_hash}`, runtimeDoc.wikilinks);
    }
    if (runtimeDoc.pii_tagged) {
      previousPiiMarks.set(id, {
        pii_tagged: true,
        pii_hit_summary: runtimeDoc.pii_hit_summary ?? "",
      });
    }
  }

  host.documentsById.clear();
  host.conceptsById.clear();
  // 契约 06 §5.3（v2.1 / ADR-097）：重建不清空 pending 候选内存镜像——wikilink 候选在
  // 重建窗口内对读侧（列表 / 详情 / 侧栏投影）持续可见，待重发现完成后原子替换。
  host.relationsById.clear();
  host.meta.loadError = null;

  try {
    const snapshot = loadDiskTruthSnapshot(
      host.libraryRealDir,
      host.getDefaultOwnerUserId?.() ?? null,
    );
    host.setSnapshotState(snapshot.ontology, snapshot.decisions);
    host.meta.currentOntologyVersion = snapshot.maxVersion;

    for (const rec of snapshot.concepts) {
      host.conceptsById.set(rec.concept.id, host.enrichConcept(rec));
    }
    for (const runtimeDoc of snapshot.documents) {
      const preserved =
        previousWikilinks.get(`${runtimeDoc.document.id}:${runtimeDoc.document.content_hash}`) ??
        runtimeDoc.wikilinks;
      const prevPii = previousPiiMarks.get(runtimeDoc.document.id);
      const withLinks: RuntimeDocument = {
        ...runtimeDoc,
        ...(preserved !== runtimeDoc.wikilinks ? { wikilinks: preserved } : {}),
        ...(prevPii
          ? { pii_tagged: prevPii.pii_tagged, pii_hit_summary: prevPii.pii_hit_summary }
          : {}),
      };
      host.documentsById.set(withLinks.document.id, host.enrichDocument(withLinks));
    }
    for (const rel of snapshot.activeRelations) {
      host.relationsById.set(rel.id, rel);
    }

    const currentConceptPaths = new Set(
      [...host.conceptsById.values()].map((rec) => rec.concept.note_path),
    );
    const autoRemovedConcepts = previousConcepts
      .filter((prev) => !host.conceptsById.has(prev.id) && !currentConceptPaths.has(prev.note_path))
      .map((prev) => prev.note_path)
      .sort((a, b) => a.localeCompare(b));

    let autoCleanedRelations: AutoCleanedRelation[] = [];
    if (snapshot.danglingRelations.length > 0) {
      if (options?.cleanDanglingRelations) {
        autoCleanedRelations = await options.cleanDanglingRelations(
          snapshot.danglingRelations.map((r) => r.id),
        );
      } else {
        autoCleanedRelations = snapshot.danglingRelations.map((r) => ({
          id: r.id,
          source_id: r.source_id,
          target_id: r.target_id,
          relation_type: r.relation_type,
          reason: "关联概念页已不存在，自动清理悬空关系",
        }));
      }
    }

    const syncedAtIso = new Date().toISOString();
    host.engine.clearAndMirror(
      host.documentsById.values(),
      host.conceptsById.values(),
      host.relationsById.values(),
      {
        ontologyVersion: String(host.meta.currentOntologyVersion),
        lastSyncedAt: syncedAtIso,
      },
    );
    host.meta.lastSyncedAt = syncedAtIso;

    pruneSupersededLlmPendings(host.engine, host.conceptsById, snapshot.decisions);
    host.engine.passages.syncIncremental(host.documentsById.values());

    // 契约 06 §5.3：常规重建保留全部运行态候选（llm_discovery 过期项已剔除；wikilink 候选
    // 全程保留至重发现原子替换）——重建后从派生层回读全部 pending 行回填内存镜像，
    // M9 LLM 候选跨重建/重启零丢失。
    for (const pending of host.engine.listAllPendingRows()) {
      host.pendingConcepts.set(pending.pending_key, pending);
    }

    return {
      concepts_count: host.conceptsById.size,
      relations_count: host.relationsById.size,
      documents_count: host.documentsById.size,
      auto_removed_concepts: autoRemovedConcepts,
      auto_cleaned_relations: autoCleanedRelations,
      ontology_version: host.meta.currentOntologyVersion,
      missing_document_ids: snapshot.missingDocumentIds,
      load_error: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    host.meta.loadError = message;
    return {
      concepts_count: 0,
      relations_count: 0,
      documents_count: 0,
      auto_removed_concepts: [],
      auto_cleaned_relations: [],
      ontology_version: host.meta.currentOntologyVersion,
      missing_document_ids: [],
      load_error: message,
    };
  }
}

/**
 * 纯只读磁盘快照装载（供独立只读进程如 `mcp-stdio.ts` 使用，零真身写、零 SQLite 整表重写）：
 * 直接从 YAML/Markdown 真身与源笔记刷新内存镜像（含策略门禁列投影与实时 `drifted`），
 * 绝不改写 `sources.yaml / relations.yaml`，绝不与主 Web 服务争抢 `clearAndMirror` 写锁。
 */
export function loadReadOnlySnapshotIntoHost(host: RebuildStoreHost): {
  load_error: string | null;
} {
  try {
    const snapshot = loadDiskTruthSnapshot(
      host.libraryRealDir,
      host.getDefaultOwnerUserId?.() ?? null,
    );
    host.documentsById.clear();
    host.conceptsById.clear();
    host.relationsById.clear();
    host.meta.loadError = null;
    host.setSnapshotState(snapshot.ontology, snapshot.decisions);
    host.meta.currentOntologyVersion = snapshot.maxVersion;
    for (const rec of snapshot.concepts) {
      host.conceptsById.set(rec.concept.id, host.enrichConcept(rec));
    }
    for (const runtimeDoc of snapshot.documents) {
      host.documentsById.set(runtimeDoc.document.id, host.enrichDocument(runtimeDoc));
    }
    for (const rel of snapshot.activeRelations) {
      host.relationsById.set(rel.id, rel);
    }
    return { load_error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    host.meta.loadError = message;
    return { load_error: message };
  }
}
