import {
  CheesesError,
  type ConceptDriftStatus,
  type ConceptObservabilityResponse,
} from "@cheeses/shared";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { ReadModelStore } from "../../core/read-model.js";

function resolveUserDisplay(
  collab: CollabSqliteEngine | undefined,
  userId: string | null,
): string | null {
  if (!userId) return null;
  if (collab) {
    const row = collab.db.prepare("SELECT name FROM org_users WHERE user_id = ?").get(userId) as
      | { name: string }
      | undefined;
    if (row && row.name.trim().length > 0) {
      return row.name;
    }
  }
  return userId === "local-owner" ? "本机所有者" : userId;
}

/**
 * `GET /api/concepts/:id/observability`（ADR-090 / M16）：
 * 聚合概念的数据观测指标（漂移状态、漂移文档数、PII 标记、MCP 可见性、出处文档数与创改者展示名）。
 */
export function getConceptObservabilityCore(
  store: ReadModelStore,
  collab: CollabSqliteEngine | undefined,
  conceptId: string,
): ConceptObservabilityResponse {
  const runtime = store.getConceptById(conceptId);
  if (!runtime) {
    throw new CheesesError(404, "NOT_FOUND", "未找到概念，请刷新后重试。");
  }

  const uniqueDocIds = [...new Set(runtime.concept.evidence.map((ev) => ev.document_id))];
  let driftedDocCount = 0;
  let missingDocCount = 0;
  let piiTagged = false;

  for (const docId of uniqueDocIds) {
    const doc = store.getDocumentById(docId);
    if (!doc) {
      missingDocCount += 1;
      continue;
    }
    if (doc.document.status === "drifted") {
      driftedDocCount += 1;
    }
    if (doc.pii_tagged) {
      piiTagged = true;
    }
  }

  let driftStatus: ConceptDriftStatus;
  if (uniqueDocIds.length === 0) {
    driftStatus = "no_source";
  } else if (driftedDocCount > 0) {
    driftStatus = "drifted";
  } else if (missingDocCount === uniqueDocIds.length) {
    driftStatus = "missing";
  } else {
    driftStatus = "synced";
  }

  const createdByUserId = runtime.concept.created_by_user_id ?? null;
  const updatedByUserId = runtime.concept.updated_by_user_id ?? null;
  const latestActivityRow = collab
    ? (collab.db
        .prepare(
          `SELECT created_at FROM activity_events
           WHERE target_kind = 'concept' AND target_id = ?
           ORDER BY created_at DESC, rowid DESC LIMIT 1`,
        )
        .get(conceptId) as { created_at: string } | undefined)
    : undefined;

  return {
    concept_id: runtime.concept.id,
    drift_status: driftStatus,
    drifted_doc_count: driftedDocCount,
    pii_tagged: piiTagged,
    mcp_accessible: runtime.mcp_accessible === 1,
    evidence_doc_count: uniqueDocIds.length,
    updated_at: latestActivityRow?.created_at ?? null,
    created_by_user_id: createdByUserId,
    updated_by_user_id: updatedByUserId,
    created_by_display: resolveUserDisplay(collab, createdByUserId),
    updated_by_display: resolveUserDisplay(collab, updatedByUserId),
  };
}
