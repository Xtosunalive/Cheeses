import fs from "node:fs";
import path from "node:path";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * v3.0 M24 概念卡 `updated_at` 解析器（契约 06 §一.2）：只读派生，零写副作用——
 * 时间源优先级：`collab.sqlite` 的 `concept_revisions.created_at` ‖ `activity_events.
 * created_at`（target_kind='concept'）取最近 → 两者皆缺（如纯磁盘扫描入库的外部概念页）
 * 回落概念页文件 `mtime`；文件缺失/越界一律 `undefined`（诚实降级，不猜时间）。
 * 读通道均为单概念 LIMIT 1 查询（collab.sqlite 体量小、revisions 每 20 条封顶），
 * 仅本文件内联只读 SQL，不改写 `core/collab-sqlite-ops.ts`。
 */
export function createConceptUpdatedAtResolver(deps: {
  readonly collab: CollabSqliteEngine;
  readonly store: ReadModelStore;
  readonly libraryRealDir: string;
}): (conceptId: string) => string | undefined {
  const { collab, store, libraryRealDir } = deps;
  return (conceptId) => {
    const revisionAt = collab.db
      .prepare(
        "SELECT created_at FROM concept_revisions WHERE concept_id = ? ORDER BY created_at DESC, rev_id DESC LIMIT 1",
      )
      .get(conceptId) as { created_at: string } | undefined;
    const activityAt = collab.db
      .prepare(
        "SELECT created_at FROM activity_events WHERE target_kind = 'concept' AND target_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get(conceptId) as { created_at: string } | undefined;
    const collabAtMs = Math.max(
      revisionAt ? Date.parse(revisionAt.created_at) : Number.NEGATIVE_INFINITY,
      activityAt ? Date.parse(activityAt.created_at) : Number.NEGATIVE_INFINITY,
    );
    if (Number.isFinite(collabAtMs)) {
      return new Date(collabAtMs).toISOString();
    }
    return noteMtimeIso(libraryRealDir, store.getConceptById(conceptId)?.concept.note_path);
  };
}

/** 概念页 mtime 兜底（路径含库根包含判定，越界/缺失跳过——与 cleanup-scanner 同纪律）。 */
function noteMtimeIso(libraryRealDir: string, notePath: string | undefined): string | undefined {
  if (!notePath) {
    return undefined;
  }
  const cleanRel = notePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const abs = path.resolve(libraryRealDir, cleanRel);
  const realRoot = path.resolve(libraryRealDir);
  if (abs !== realRoot && !abs.startsWith(realRoot + path.sep)) {
    return undefined;
  }
  try {
    return new Date(fs.statSync(abs).mtimeMs).toISOString();
  } catch {
    return undefined;
  }
}
