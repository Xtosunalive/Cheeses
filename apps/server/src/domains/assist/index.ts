import type {
  CleanupListResponse,
  DedupeScanQuery,
  DedupeScanResponse,
  RelationPreviewQuery,
  RelationPreviewResponse,
  RelationSuggestionsQuery,
  RelationSuggestionsResponse,
} from "@cheeses/shared";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { scanCleanupItems } from "./cleanup-scanner.js";
import { scanDedupeCandidates } from "./dedupe-detector.js";
import { buildOrgDirectory } from "./org-directory.js";
import { buildRelationPreview } from "./relation-preview.js";
import { scanRelationSuggestions } from "./relation-suggester.js";

/**
 * v3.0 M23 建库辅助域门面（Rule 5a：唯一跨域入口；Rule 3：物理零写权——本域仅含
 * 只读探测器，采纳 / 忽略一律经 domains/governance 的 AssistAdoptionService 转
 * CommandService 串行队列落盘）。
 *
 * - `scanDedupe`：VAL-14 去重候选（exact_norm 强信号 + fts_neighbor 弱信号）；
 * - `scanRelationSuggestions`：VAL-15 建图建议（文档共现分 ‖ 已确认边图拓扑分，双路隔离）；
 * - `previewRelation`：建图写入前 1 跳预览（判环 / 已存在 / 类型允许性 / 度影响，纯只读）；
 * - `scanCleanupList`：M24 治理清理清单（5 类硬规则只读派生）。
 * 清洁度扫描器 `scanCleanupItems` 为独立导出（M24 UI/投影消费）。
 */
export class AssistService {
  private readonly store: ReadModelStore;
  private readonly collab: CollabSqliteEngine;
  private readonly libraryRealDir: string;

  constructor(store: ReadModelStore, collab: CollabSqliteEngine, libraryRealDir: string) {
    this.store = store;
    this.collab = collab;
    this.libraryRealDir = libraryRealDir;
  }

  /** VAL-14 去重候选扫描（ignored 指纹不复现；pending 侧按作者可见性过滤）。 */
  scanDedupe(query: DedupeScanQuery, actor?: ActorFilter): DedupeScanResponse {
    return scanDedupeCandidates(
      { store: this.store, directory: buildOrgDirectory(this.collab), actor },
      query,
    );
  }

  /** VAL-15 建图建议扫描（共现与拓扑双路隔离打分，确定性排序）。 */
  scanRelationSuggestions(
    query: RelationSuggestionsQuery,
    actor?: ActorFilter,
  ): RelationSuggestionsResponse {
    return scanRelationSuggestions(
      { store: this.store, directory: buildOrgDirectory(this.collab), actor },
      query,
    );
  }

  /** 写入前 1 跳预览（零写副作用；不校验 422，改以布尔标记如实回报）。 */
  previewRelation(query: RelationPreviewQuery): RelationPreviewResponse {
    return buildRelationPreview(this.store, query);
  }

  /**
   * v3.0 M24 治理清理清单（AC-R2-12）：包装独立扫描器 `scanCleanupItems`（5 类判定
   * 计算零改动），注入库根目录使 `stale_updated` 生效；响应按契约回填 total 与扫描时刻。
   */
  scanCleanupList(): CleanupListResponse {
    const items = scanCleanupItems(this.store, { libraryRealDir: this.libraryRealDir });
    return { items, total: items.length, scanned_at: new Date().toISOString() };
  }
}

export { scanCleanupItems, STALE_UPDATED_DAYS } from "./cleanup-scanner.js";
export type { CleanupItem, CleanupKind, CleanupScanOptions } from "./cleanup-scanner.js";
