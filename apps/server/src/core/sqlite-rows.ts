import type {
  Concept,
  ConceptProperties,
  Evidence,
  PendingConcept,
  SourceDocument,
} from "@cheeses/shared";
import { normalizeTerm } from "@cheeses/shared";
import type { RuntimeConcept, RuntimeDocument, RuntimeRelation } from "./read-model.js";
import { segmentTextForFts } from "./sqlite-fts.js";
import { documentsTable, pendingConceptsTable, relationsTable } from "./sqlite-schema.js";

/**
 * Mapping between runtime projections (hot in-process mirror of the truth) and the
 * `.cheeses/index.sqlite` derived rows (contract 06 §五). M5 三维正交状态
 * （`source_root` / `mount_status` / `excluded_by_blacklist`）由上游 Command/rebuild
 * 依据 `ontology.yaml#ignore_paths` 计算后写入；fts_documents 仅索引 mounted 且
 * 未拉黑文档正文（见 sqlite-engine.writeDocument 不变量过滤）。
 */

function parentDirPath(relativePath: string): string {
  const idx = relativePath.lastIndexOf("/");
  return idx === -1 ? "" : relativePath.slice(0, idx);
}

export function documentRowValues(doc: RuntimeDocument) {
  const d: SourceDocument = doc.document;
  return {
    id: d.id,
    sourceRoot: d.source_root,
    relativePath: d.relative_path,
    dirPath: parentDirPath(d.relative_path),
    title: d.title,
    contentHash: d.content_hash,
    acknowledgedHash: d.acknowledged_hash,
    syncStatus: d.status,
    mountStatus: d.mount_status,
    excludedByBlacklist: d.excluded_by_blacklist ? 1 : 0,
    // 1.0 计算态投影（契约 06 §5.1）：enricher 未注册/未计算时落缺省 `[] / 0 / 0 / []`
    sourceTagsJson: JSON.stringify(doc.source_tags ?? []),
    resolvedDomainIdsJson: JSON.stringify(doc.resolved_domain_ids ?? []),
    // v1.3 门禁列（ADR-073）：云端后台语义编译投影（唯一由 core/policy 计算）。
    aiBatchAllowed: doc.ai_batch_allowed ?? 0,
    piiTagged: doc.pii_tagged ? 1 : 0,
    piiHitSummary: doc.pii_hit_summary ?? "",
    authorUserId: d.author_user_id ?? null,
    wikilinksJson: JSON.stringify(doc.wikilinks),
    lastScannedAt: d.last_scanned_at ?? d.acknowledged_at,
  };
}

export function conceptRowValues(record: RuntimeConcept) {
  const c: Concept = record.concept;
  return {
    id: c.id,
    name: c.name,
    normalizedName: normalizeTerm(c.name),
    summary: c.summary,
    keyPointsJson: JSON.stringify(c.key_points),
    aliasesJson: JSON.stringify(c.aliases),
    tagsJson: JSON.stringify(c.tags),
    domainIdsJson: JSON.stringify(c.domain_ids),
    propertiesJson: JSON.stringify(c.properties),
    certification: c.certification,
    lifecycle: c.lifecycle,
    replacedBy: null,
    formatStatus: c.format_status,
    formatErrorJson: record.format_error ? JSON.stringify(record.format_error) : null,
    notePath: c.note_path,
    fileSha256: record.file_sha256,
    ontologyVersion: c.ontology_version,
    freeBodyReadonly: record.free_body_markdown,
    // v1.3 MCP 暴露门禁列（ADR-073）：enricher 未注册/未计算时落缺省 0（Fail-Closed）
    mcpAccessible: record.mcp_accessible ?? 0,
    createdByUserId: c.created_by_user_id ?? null,
    updatedByUserId: c.updated_by_user_id ?? null,
  };
}

export function conceptChildRows(record: RuntimeConcept) {
  const c = record.concept;
  const domainRows = c.domain_ids.map((domainId) => ({ conceptId: c.id, domainId }));
  const propertyRows = Object.entries(c.properties as ConceptProperties).map(([key, value]) => ({
    conceptId: c.id,
    propKey: key,
    propValue: String(value),
  }));
  const evidenceRows = c.evidence.map((ev: Evidence) => ({
    conceptId: c.id,
    documentId: ev.document_id,
    sourceRoot: "default",
    relativePath: ev.relative_path,
    dirPath: parentDirPath(ev.relative_path),
    locator: ev.locator,
    excerpt: ev.excerpt,
    contentHash: ev.content_hash,
  }));
  return { domainRows, propertyRows, evidenceRows };
}

/**
 * FTS content values for one concept. CJK runs are per-character segmented at write
 * time (contract tokenizer `unicode61` cannot split CJK); raw originals are never lost
 * because the authoritative fields live in `concepts` and the hot runtime mirror.
 */
export function conceptFtsValues(record: RuntimeConcept) {
  const c = record.concept;
  const propertiesText = Object.entries(c.properties as ConceptProperties)
    .map(([key, value]) => `${key}:${String(value)}`)
    .join(" ");
  return {
    conceptId: c.id,
    name: segmentTextForFts(c.name),
    aliasesText: segmentTextForFts(c.aliases.join(" ")),
    summary: segmentTextForFts(c.summary),
    keyPointsText: segmentTextForFts(c.key_points.join(" ")),
    tagsText: segmentTextForFts(c.tags.join(" ")),
    propertiesText: segmentTextForFts(propertiesText),
  };
}

export function pendingRowValues(item: PendingConcept, discoveredAt: string) {
  return {
    pendingKey: item.pending_key,
    // 契约 06 §5.1：origin 缺省 wikilink（AST 双链）；llm_discovery 行由 M9 管线显式标注。
    origin: item.origin ?? "wikilink",
    // M9 扩列：run_id / draft_summary / draft_properties / suggested_domain_id
    //（wikilink 行保持缺省空值，llm_discovery 行由管线写入）。
    runId: item.run_id ?? "",
    draftSummary: item.draft_summary ?? "",
    draftKeyPointsJson: JSON.stringify(
      (item.draft_key_points ?? []).map((p) => p.trim()).filter(Boolean),
    ),
    // 归并采纳的次词别名（draft_aliases）暂存于 draft_properties_json 保留键 `$aliases`
    //（契约 DDL 不加列；行解析见 sqlite-proposal-ops.listAllPendingRowsOp）。
    draftPropertiesJson: JSON.stringify({
      ...(item.draft_properties ?? {}),
      ...(item.draft_aliases && item.draft_aliases.length > 0
        ? { $aliases: item.draft_aliases }
        : {}),
    }),
    suggestedDomainId: item.suggested_domain_id ?? "",
    ownerUserId: item.owner_user_id ?? null,
    name: item.name,
    normalizedName: normalizeTerm(item.name),
    evidenceJson: JSON.stringify(item.evidence),
    discoveredAt,
  };
}

export function relationRowValues(rel: RuntimeRelation) {
  const r = rel;
  return {
    id: r.id,
    sourceId: r.source_id,
    targetId: r.target_id,
    relationType: r.relation_type,
    rationale: r.rationale,
    evidenceJson: JSON.stringify(r.evidence),
    lifecycle: r.lifecycle,
    ontologyVersion: r.ontology_version ?? 1,
    createdAt: r.created_at ?? new Date(0).toISOString(),
  };
}
