import type {
  CleanupListResponse,
  ConceptGroupSummariesResponse,
  DedupeScanQuery,
  DedupeScanResponse,
  FarClusterHintsResponse,
  GraphComponentsResponse,
  RelationImpactPreviewQuery,
  RelationImpactPreviewResponse,
  RelationPreviewQuery,
  RelationPreviewResponse,
  RelationSuggestionsQuery,
  RelationSuggestionsResponse,
} from "@cheeses/shared";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import { summarizeConceptGroupCounts } from "../../core/read-model-projections.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { scanCleanupItems } from "./cleanup-scanner.js";
import { scanDedupeCandidates } from "./dedupe-detector.js";
import { scanFarClusterHints, scanGraphComponents } from "./graph-insights.js";
import { buildOrgDirectory } from "./org-directory.js";
import { buildRelationImpactPreview, buildRelationPreview } from "./relation-preview.js";
import { scanRelationSuggestions } from "./relation-suggester.js";

/**
 * v3.0 M23 建库辅助域门面（Rule 5a：唯一跨域入口；Rule 3：物理零写权——本域仅含
 * 只读探测器，采纳 / 忽略一律经 domains/governance 的 AssistAdoptionService 转
 * CommandService 串行队列落盘）。
 *
 * - `scanDedupe`：VAL-14 去重候选（exact_norm 强信号 + alias_glossary 桥接 + fts_neighbor 弱信号）；
 * - `scanRelationSuggestions`：VAL-15 建图建议（文档共现分 ‖ 已确认边图拓扑分，双路隔离；
 *   v3.1 增正交行窗口共现依据）；
 * - `previewRelation`：建图写入前 1 跳预览（判环 / 已存在 / 类型允许性 / 度影响，纯只读）；
 * - `scanCleanupList`：M24 治理清理清单（5 类硬规则只读派生）；
 * - `previewRelationImpact` / `scanGraphComponents` / `scanFarClusterHints` /
 *   `summarizeConceptGroups`：v3.1 M25 只读洞察四路（ADR-104，多跳影响预览 / 独立分量 /
 *   远簇提示 / 分组汇总，全部 0 写副作用）。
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

  /** v3.1 多跳影响预览（ADR-104）：certified + active 边 2–3 跳无向 BFS，0 写副作用。 */
  previewRelationImpact(query: RelationImpactPreviewQuery): RelationImpactPreviewResponse {
    return buildRelationImpactPreview(this.store, query);
  }

  /** v3.1 图谱独立分量投影（ADR-104）：复用 cleanup-scanner 同源无向连通分量口径。 */
  scanGraphComponents(): GraphComponentsResponse {
    return scanGraphComponents(this.store);
  }

  /** v3.1 最大分量内跨簇远距离弱连接提示（ADR-104）：缺省阈值 4 跳，纯只读不断言应连。 */
  scanFarClusterHints(): FarClusterHintsResponse {
    return scanFarClusterHints(this.store);
  }

  /**
   * v3.1 概念库按类型 / 生命周期分组汇总（ADR-104）：包装 core `summarizeConceptGroupCounts`
   * 投影（可见集与既有概念库视图一致），响应回填扫描时刻。
   */
  summarizeConceptGroups(query: DedupeScanQuery): ConceptGroupSummariesResponse {
    const summary = summarizeConceptGroupCounts(this.store, query.domain_id);
    return { ...summary, scanned_at: new Date().toISOString() };
  }
}

export { scanCleanupItems, STALE_UPDATED_DAYS } from "./cleanup-scanner.js";
export type { CleanupItem, CleanupKind, CleanupScanOptions } from "./cleanup-scanner.js";
export { FAR_CLUSTER_HINT_CAP, scanFarClusterHints } from "./graph-insights.js";
