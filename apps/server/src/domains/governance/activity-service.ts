import { CheesesError, type ConceptActivityResponse } from "@cheeses/shared";
import {
  type CollabSqliteEngine,
  listConceptActivityEvents,
} from "../../core/collab-sqlite-ops.js";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * `GET /api/concepts/:id/activity`（ADR-090 / M16）：
 * 查询概念在 `collab.sqlite#activity_events` 中的创改审计事件流（M17 扩充合并与提案事件）。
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
}
