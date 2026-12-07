import { CheesesError, type ConceptActivityResponse } from "@cheeses/shared";
import {
  type CollabSqliteEngine,
  insertActivityEvent,
  listConceptActivityEvents,
} from "../../core/collab-sqlite-ops.js";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * `GET /api/concepts/:id/activity`（ADR-090 / M16 / M17）：
 * 查询与记录概念在 `collab.sqlite#activity_events` 中的创改、3-Way 合并与提案审计事件流。
 */
export class ActivityService {
  private readonly store: ReadModelStore;
  private readonly collab: CollabSqliteEngine;

  constructor(store: ReadModelStore, collab: CollabSqliteEngine) {
    this.store = store;
    this.collab = collab;
  }

  getConceptActivity(conceptId: string): ConceptActivityResponse {
    const runtime = this.store.getConceptById(conceptId);
    if (!runtime) {
      throw new CheesesError(404, "NOT_FOUND", "未找到概念，请刷新后重试。");
    }
    const events = listConceptActivityEvents(this.collab, conceptId);
    return { events };
  }

  recordProposalEvent(input: {
    readonly targetKind: string;
    readonly targetId: string;
    readonly actorUserId: string;
    readonly eventType:
      | "proposal.created"
      | "proposal.approved"
      | "proposal.rejected"
      | "proposal.withdrawn"
      | "proposal.superseded";
    readonly summary: string;
    readonly payload?: Record<string, unknown>;
    readonly createdAt?: string;
  }): string {
    return insertActivityEvent(this.collab, {
      targetKind: input.targetKind,
      targetId: input.targetId,
      actorUserId: input.actorUserId,
      eventType: input.eventType,
      summary: input.summary,
      payloadJson: JSON.stringify(input.payload ?? {}),
      createdAt: input.createdAt ?? new Date().toISOString(),
    });
  }

  recordConceptMergedEvent(input: {
    readonly conceptId: string;
    readonly actorUserId: string;
    readonly fileSha256: string;
    readonly mergedFields?: readonly string[];
    readonly proposalId?: string;
    readonly createdAt?: string;
  }): string {
    return insertActivityEvent(this.collab, {
      targetKind: "concept",
      targetId: input.conceptId,
      actorUserId: input.actorUserId,
      eventType: "concept.merged",
      summary: "3-Way 自动合并概念变更",
      payloadJson: JSON.stringify({
        file_sha256: input.fileSha256,
        ...(input.mergedFields ? { merged_fields: input.mergedFields } : {}),
        ...(input.proposalId ? { proposal_id: input.proposalId } : {}),
      }),
      createdAt: input.createdAt ?? new Date().toISOString(),
    });
  }
}
