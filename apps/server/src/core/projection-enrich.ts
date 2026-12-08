import type { Evidence } from "@cheeses/shared";
import type { ProjectionEnricher, RuntimeConcept, RuntimeDocument } from "./read-model.js";

/**
 * 投影 enrichment 应用点（ADR-049 / Rule 1 依赖倒置缝）：把 `ProjectionEnricher` 回调
 * 结果合并进待落库的 Runtime 行。从 `sqlite-store.ts` 拆出为纯模块函数，保持宿主
 * store 单文件 ≤400 行；行为与原私有方法逐一相同（未注册 enricher 时直通）。
 */

/** 合并文档投影 enrichment（领域解析 / 云端编译门禁 / source_tags / PII 系统标记）。 */
export function enrichDocument(
  doc: RuntimeDocument,
  enricher: ProjectionEnricher | null,
  existingById: ReadonlyMap<string, RuntimeDocument>,
): RuntimeDocument {
  if (!enricher) {
    return doc;
  }
  const existing = existingById.get(doc.document.id);
  const enrichment = enricher({
    document: doc.document,
    contentMarkdown: doc.content_markdown,
    previousPiiTagged: doc.pii_tagged ?? existing?.pii_tagged,
    previousPiiHitSummary: doc.pii_hit_summary ?? existing?.pii_hit_summary,
  });
  return {
    ...doc,
    ...(enrichment.resolved_domain_ids !== undefined
      ? { resolved_domain_ids: [...enrichment.resolved_domain_ids] }
      : {}),
    ...(enrichment.ai_batch_allowed !== undefined
      ? { ai_batch_allowed: enrichment.ai_batch_allowed }
      : {}),
    ...(enrichment.source_tags !== undefined ? { source_tags: [...enrichment.source_tags] } : {}),
    ...(enrichment.pii_tagged !== undefined ? { pii_tagged: enrichment.pii_tagged } : {}),
    ...(enrichment.pii_hit_summary !== undefined
      ? { pii_hit_summary: enrichment.pii_hit_summary }
      : {}),
  };
}

/** 合并概念投影 enrichment（MCP 暴露门禁 mcp_accessible）。 */
export function enrichConcept(
  record: RuntimeConcept,
  enricher: ProjectionEnricher | null,
): RuntimeConcept {
  if (!enricher) {
    return record;
  }
  const enrichment = enricher({ concept: record.concept });
  return {
    ...record,
    ...(enrichment.mcp_accessible !== undefined
      ? { mcp_accessible: enrichment.mcp_accessible }
      : {}),
  };
}

/**
 * 概念写/删后的 `concept_ref` 通道投影保鲜（人工终验 #55 回归）：对受影响证据文档
 * （概念写前后证据文档并集，删除取原证据集）重跑文档 enricher 并原位更新内存镜像，
 * 仅当域归属投影实际变化时返回待回写行（零变化零写放大）。与扫盘 / 域 CRUD 全量重算
 * 同一 `enrichDocument` 口径，保证三处投影同源；由 store 持有的注入 enricher 驱动，
 * Rule 1 零 domains 反向依赖。
 */
export function refreshDocumentsForEvidenceChange(
  documentsById: Map<string, RuntimeDocument>,
  enricher: ProjectionEnricher | null,
  before: readonly Pick<Evidence, "document_id">[] = [],
  after: readonly Pick<Evidence, "document_id">[] = [],
  writeDocument?: (doc: RuntimeDocument) => void,
): RuntimeDocument[] {
  const affectedDocIds = new Set<string>();
  for (const ev of before) affectedDocIds.add(ev.document_id);
  for (const ev of after) affectedDocIds.add(ev.document_id);
  const changed: RuntimeDocument[] = [];
  for (const docId of affectedDocIds) {
    const runtime = documentsById.get(docId);
    if (!runtime) continue;
    const enriched = enrichDocument(runtime, enricher, documentsById);
    if (
      (enriched.resolved_domain_ids ?? []).join("\u0000") ===
      (runtime.resolved_domain_ids ?? []).join("\u0000")
    ) {
      continue;
    }
    documentsById.set(enriched.document.id, enriched);
    changed.push(enriched);
  }
  for (const doc of changed) writeDocument?.(doc);
  return changed;
}
