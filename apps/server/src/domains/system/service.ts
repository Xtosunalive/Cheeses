import type { RebuildIndexResponse, SystemStatusResponse } from "@cheeses/shared";
import type { CommandService } from "../../core/command.js";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { SYNC_LOGS_DEFAULT_LIMIT } from "../../core/sqlite-schema.js";
// Cross-domain consumption goes through the documents facade barrel (ARCHITECTURE §3.2).
import type { DocumentService } from "../documents/index.js";

export class SystemService {
  private readonly store: ReadModelStore;
  private readonly command: CommandService;
  private readonly documents: DocumentService;
  /** 监听偏好提供方（组合根注入 `() => watcher.isEnabled()`，避免跨域持有 watcher 实例）。 */
  private readonly watcherEnabledProvider: () => boolean;
  /** 审计保留天数提供方（契约 06 §5.3：启动时按保留期触发过期清理）。 */
  private readonly auditRetentionDaysProvider?: () => number;
  /** 示例库标识提供方（v3.16：读取当前激活库是否 `is_demo`）。 */
  private readonly isDemoProvider?: () => boolean;

  constructor(
    store: ReadModelStore,
    command: CommandService,
    documents: DocumentService,
    watcherEnabledProvider: () => boolean,
    auditRetentionDaysProvider?: () => number,
    isDemoProvider?: () => boolean,
  ) {
    this.store = store;
    this.command = command;
    this.documents = documents;
    this.watcherEnabledProvider = watcherEnabledProvider;
    this.auditRetentionDaysProvider = auditRetentionDaysProvider;
    this.isDemoProvider = isDemoProvider;
  }

  /**
   * Boot-time initialization: loads truth files and builds in-memory index + AST discovery.
   * Preserves `meta.loadError` instead of crashing so `/api/system/status` can report
   * anti-fake-zero error states when a truth file is malformed.
   *
   * M5（AC-R1-04）：末尾追加一次 `boot` 自动同步（runSyncedScan 内部已记录 sync_logs）。
   * 失败仅记 `error` 流水、绝不阻断启动；`load_error` 语义保留照常上报。
   */
  async initializeOnBoot(): Promise<void> {
    try {
      await this.documents.runSyncedScan("boot");
    } catch {
      // 同步失败已由 runSyncedScan 记入 sync_logs（status:"error"，中文错误摘要）
      // 且 store.meta.loadError 已保留，启动继续（反假零：/api/system/status 照常上报）。
    }
    // 契约 06 §5.3：启动时按 local-security.json#audit_retention_days 触发过期审计清理
    if (this.auditRetentionDaysProvider) {
      try {
        this.store.pruneExpiredAuditLogs(this.auditRetentionDaysProvider());
      } catch {
        // 私有安全文件损坏或数据库重建期不阻断启动（安全读口仍保持 fail-closed）
      }
    }
  }

  /**
   * `GET /api/system/status`: returns safe vault summary (basename only, never absolute paths).
   * M5 契约 8 字段（contract 07 §2.2）：`last_scanned_at` 移除、新增 `last_synced_at` /
   * `watcher_enabled` / `git_available` / `recent_sync_events`。
   */
  getVisiblePendingCount(actor: ActorFilter): number {
    return this.store.listConcepts({ actor }).counts.pending;
  }

  getStatus(actor?: ActorFilter): SystemStatusResponse {
    const meta = this.store.getMeta();
    const conceptsSummary = this.store.listConcepts({ actor });
    const allDocs = this.store.listDocuments();
    const ignorePaths = this.store.getOntology().ignore_paths;
    // 拉黑冻结期不参与计数（ADR-039 三维正交，AC-R1-05）：与文档树 total/drifted 口径一致，
    // 实时叠加 ignore_paths 判定防止并发查询窗口闪现。
    const managedDocs = allDocs.filter(
      (d) =>
        !d.document.excluded_by_blacklist &&
        !isBlacklistedRelPath(d.document.relative_path, ignorePaths),
    );

    return {
      library_name: meta.libraryDirName,
      ontology_version: meta.currentOntologyVersion,
      last_synced_at: meta.lastSyncedAt,
      watcher_enabled: this.watcherEnabledProvider(),
      // 0.2 恒为 false：自动 Git 防风暴提交与版本回退 UI 归 1.1+（simple-git 接缝预留）。
      git_available: false,
      counts: {
        docs: managedDocs.length,
        drifted_docs: managedDocs.filter((d) => d.document.status === "drifted").length,
        concepts: conceptsSummary.counts.certified,
        pending_concepts: conceptsSummary.counts.pending,
        invalid_concepts: conceptsSummary.counts.invalid,
        relations: this.store.listRelations().length,
      },
      recent_sync_events: this.store.listRecentSyncLogs(SYNC_LOGS_DEFAULT_LIMIT),
      load_error: meta.loadError,
      welcome_mode: false,
      is_demo: this.isDemoProvider?.() ?? false,
    };
  }

  /**
   * `POST /api/library/rebuild-index`（AC-R6-01 胶囊兜底手动重建，零丢失且可回看）：
   * 清空并从真身重建读模型（悬空关系经 Command 级联清理），再跑 AST 发现；与
   * `runSyncedScan` 同口径记录 sync_logs（trigger 记 `manual_calibrate`，summary 含「重建」）：
   * 成功 `ok` + 刷新 `last_synced_at`；失败 `error`（summary 含「重建」与中文错误消息）后重抛。
   */
  async runSyncedRebuild(): Promise<RebuildIndexResponse> {
    const startedAt = new Date().toISOString();
    const startMs = Date.now();
    try {
      const rebuilt = await this.command.rebuildIndex();
      this.documents.refreshDiscoveryForAllActiveDocuments();
      this.store.appendSyncLog({
        trigger: "manual_calibrate",
        started_at: startedAt,
        duration_ms: Date.now() - startMs,
        status: "ok",
        summary: `重建本地搜索索引：概念 ${rebuilt.concepts_count}、关系 ${rebuilt.relations_count}、文档 ${rebuilt.documents_count}`,
      });
      this.store.setLastSyncedAt(startedAt);
      return rebuilt;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      try {
        this.store.appendSyncLog({
          trigger: "manual_calibrate",
          started_at: startedAt,
          duration_ms: Date.now() - startMs,
          status: "error",
          summary: `重建本地搜索索引失败：${message}`,
        });
      } catch {
        // 索引底层损坏时记录日志失败不得掩盖原始异常
      }
      throw err;
    }
  }
}
