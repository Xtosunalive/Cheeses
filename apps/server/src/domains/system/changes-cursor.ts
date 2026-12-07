import type { ChangesSinceQuery, ChangesSinceResponse } from "@cheeses/shared";
import {
  type CollabSqliteEngine,
  getLatestSystemChangeCursor,
  listSystemChangesSince,
} from "../../core/collab-sqlite-ops.js";

/**
 * 增量游标轮询服务（ADR-088 / 契约 07 §4.2）：
 * 读 `collab.sqlite#system_change_cursors` 单调递增整数游标，供前端/外部轮询。
 */
export class ChangesCursorService {
  private readonly collab: CollabSqliteEngine;

  constructor(collab: CollabSqliteEngine) {
    this.collab = collab;
  }

  getChangesSince(query: ChangesSinceQuery): ChangesSinceResponse {
    const changes = listSystemChangesSince(this.collab, query.cursor, query.limit);
    const latestCursor = getLatestSystemChangeCursor(this.collab);
    return {
      cursor: query.cursor,
      latest_cursor: latestCursor,
      changes,
    };
  }
}
