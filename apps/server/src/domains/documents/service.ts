import fs from "node:fs";
import {
  type AcknowledgeDocumentResponse,
  type AuthContext,
  CheesesError,
  type DocumentDetailResponse,
  type DocumentResolvedLink,
  type DocumentsTreeQuery,
  type DocumentsTreeResponse,
  type DomainAssetsTreeResponse,
  MAX_SOURCE_FILE_BYTES,
  type PatchDocumentAuthorRequest,
  type PatchDocumentAuthorResponse,
  type ScanLibraryResponse,
  type SyncLogTrigger,
  type UpdateWatcherResponse,
} from "@cheeses/shared";
import { saveWatcherEnabled } from "../../boot/local-mounts.js";
import { assertPathInSandbox } from "../../boot/sandbox.js";
import type { AuditChainManager } from "../../core/audit-chain.js";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { CommandService } from "../../core/command.js";
import { sha256Hex } from "../../core/loader-truth.js";
import { type ActorFilter, canActorSeeAuthor } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { matchesIgnorePath, normalizeIgnorePathPrefix } from "../../core/validator.js";
import type { DiscovererPort } from "../discovery/index.js";
import { getDomainAssetsTreeCore } from "./assets-tree.js";
import { updateDocumentAuthorCore } from "./author-attribution.js";
import { getDocumentDetailCore } from "./detail.js";
import {
  type AfterScanCallback,
  type DelayedSyncLogEntry,
  recordRuntimeClosedRejectOnce,
  recordScanCallbackFailure,
} from "./scan-callback-log.js";
import { scanLibraryCore } from "./scan.js";
import { refreshDiscoveryForAllActiveDocuments } from "./scanner.js";
import { computeSyncStateFingerprint, formatSyncSummary } from "./sync-log-summary.js";
import { documentsTreeProjection } from "./tree.js";
import type { WatcherControl } from "./watcher.js";

/**
 * Documents domain facade (Query side + scan orchestration). Public method signatures are
 * the domain contract; the heavy kernels live in the sibling modules (`scanner` / `scan` /
 * `tree` / `detail` / `watcher` / `sync-log-summary` / `scan-callback-log`) and all truth
 * writes go exclusively through `CommandService`.
 */

export class DocumentService {
  private readonly libraryRealDir: string;
  private readonly store: ReadModelStore;
  private readonly command: CommandService;
  private readonly discoverer: DiscovererPort;
  private readonly collab?: CollabSqliteEngine;
  private readonly auditChain?: AuditChainManager;
  private watcherControl: WatcherControl | null = null;
  private linkRefreshHook?: () => void | Promise<void>;
  private afterScanCallbacks: AfterScanCallback[] = [];
  private documentLinksResolver?: (docId: string, actor?: ActorFilter) => DocumentResolvedLink[];
  /** 运行态生命周期标记：组合根关库（切库/备份替换）时置位，晚到同步拒绝（ADR-119）。 */
  private runtimeClosed = false;
  /**
   * 延迟日志通道（组合根 `closeRuntimeSafe` 注入，ADR-119）：运行态已关时的错误流水经它
   * 写**原库** sync_logs——当前同库用当前新 store，否则 core 对原库现有 index.sqlite
   * 极小写入；绝不写另一库、绝不重开运行态、绝不创建文件。
   */
  private delayedLog?: (entry: DelayedSyncLogEntry) => void;

  constructor(
    libraryRealDir: string,
    store: ReadModelStore,
    command: CommandService,
    discoverer: DiscovererPort,
    collab?: CollabSqliteEngine,
    auditChain?: AuditChainManager,
  ) {
    this.libraryRealDir = libraryRealDir;
    this.store = store;
    this.command = command;
    this.discoverer = discoverer;
    this.collab = collab;
    this.auditChain = auditChain;
  }

  /** Composition root wires the LibraryWatcher control after construction (no service cycle). */
  setWatcherControl(control: WatcherControl): void {
    this.watcherControl = control;
  }

  /**
   * Composition root wires post-scan/refresh hook (e.g. document link index refresh) without
   * domain cycles. 派生刷新（`refreshDiscoveryForAllActiveDocuments`）只走本钩子，绝不触发
   * 历史采集回调（v3.7 ADR-119）。
   */
  setAfterScanHook(hook: () => void | Promise<void>): void {
    this.linkRefreshHook = hook;
  }

  /**
   * 组合根关库时置位并注入延迟日志通道（`app.closeRuntimeSafe`）；只关不重开。
   */
  markRuntimeClosed(delayedLog?: (entry: DelayedSyncLogEntry) => void): void {
    this.runtimeClosed = true;
    this.delayedLog = delayedLog;
  }

  /**
   * v3.7 W2：扫描完成回调列表（按注册顺序执行：先引用刷新 `document-links`、后历史采集
   * `evidence-capture`，派生刷新不走列表）。每个回调独立隔离：失败只记固定描述 + 安全
   * 错误码（任何原始异常消息——可能含路径与正文——不得进 stderr 或 sync_logs），不阻断
   * 其他回调、不影响扫描结果；运行态已关时经延迟通道记原库 sync_logs，绝不重开旧采集。
   */
  addAfterScanCallback(callback: AfterScanCallback): void {
    this.afterScanCallbacks.push(callback);
  }

  /**
   * 依次执行回调列表并逐个隔离失败（契约 06 §五.7 / UI-R24-01）：每个回调失败独立记一条
   * 可区分的脱敏流水（优先当前 store，运行态已关走延迟通道写原库）；不在本轮触已关句柄。
   */
  private async runAfterScanCallbacks(trigger: SyncLogTrigger, startedAt: string): Promise<void> {
    for (const callback of this.afterScanCallbacks) {
      if (this.runtimeClosed) return;
      try {
        await callback.run();
      } catch (error) {
        recordScanCallbackFailure({
          store: this.store,
          trigger,
          startedAt,
          callbackName: callback.name,
          code: error instanceof CheesesError ? error.code : "INTERNAL_ERROR",
          delayedLog: this.delayedLog,
          runtimeClosed: this.runtimeClosed,
        });
      }
    }
  }

  /** Composition root wires document link resolver for GET /api/documents/:id. */
  setDocumentLinksResolver(
    resolver: (docId: string, actor?: ActorFilter) => DocumentResolvedLink[],
  ): void {
    this.documentLinksResolver = resolver;
  }

  refreshDiscoveryForAllActiveDocuments(): void {
    refreshDiscoveryForAllActiveDocuments(this.libraryRealDir, this.store, this.discoverer);
    void this.linkRefreshHook?.();
  }

  /**
   * Full library scan kernel (kept as the raw `runExclusive` primitive for internal reuse);
   * every HTTP route / watcher / boot entry goes through {@link runSyncedScan} instead.
   */
  async scanLibrary(): Promise<ScanLibraryResponse> {
    return scanLibraryCore(this.libraryRealDir, this.store, this.command, this.discoverer);
  }

  /**
   * M5 同步入口（契约 06 §五.7 sync_logs）：记录 started_at / 耗时，成功写 `ok` 流水并刷新
   * `last_synced_at`，失败写 `error` 流水（summary 为中文错误消息）后重抛。
   */
  async runSyncedScan(trigger: SyncLogTrigger): Promise<ScanLibraryResponse> {
    const startedAt = new Date().toISOString();
    const startMs = Date.now();
    // 关闭拒绝流水单独去重：同一次关闭重复拒绝（入口 / 收尾 / 捕获）至多一条；
    // 各回调自身失败流水独立记录、互不挤占（ADR-119：晚到写入拒绝并记日志）。
    const rejectState = { recorded: false };
    const recordRejectOnce = (): void => {
      recordRuntimeClosedRejectOnce({
        store: this.store,
        delayedLog: this.delayedLog,
        runtimeClosed: this.runtimeClosed,
        state: rejectState,
        trigger,
        startedAt,
        code: "EVIDENCE_RUNTIME_CLOSED",
      });
    };
    // 运行态已关（切库后晚到启动的同步）：拒绝并经延迟通道记原库错误流水（ADR-119）。
    if (this.runtimeClosed) {
      recordRejectOnce();
      throw new CheesesError(
        409,
        "EVIDENCE_RUNTIME_CLOSED",
        "该知识库运行态已关闭，本次晚到同步已拒绝。",
      );
    }
    const beforeFingerprint = trigger !== "boot" ? computeSyncStateFingerprint(this.store) : "";
    try {
      const result = await this.scanLibrary();
      // 实扫引用刷新入有序隔离回调列表（document-links → evidence-capture）。
      await this.runAfterScanCallbacks(trigger, startedAt);
      // 回调返回后先检查关闭，再访问 store 计算 fingerprint：回调期间运行态被关闭
      // 则自然拒绝（EVIDENCE_RUNTIME_CLOSED），不触碰已关句柄（成功流水零变化）。
      if (this.runtimeClosed) {
        recordRejectOnce();
        throw new CheesesError(
          409,
          "EVIDENCE_RUNTIME_CLOSED",
          "该知识库运行态已关闭，本次同步结果已丢弃。",
        );
      }
      const hasDataMutation =
        trigger !== "boot" &&
        (trigger === "blacklist_change" ||
          result.auto_moved_docs.length > 0 ||
          result.auto_removed_docs.length > 0 ||
          result.auto_removed_concepts.length > 0 ||
          result.auto_cleaned_relations.length > 0 ||
          computeSyncStateFingerprint(this.store) !== beforeFingerprint);
      const hasEffectiveChange = trigger !== "watcher" || hasDataMutation;
      if (hasEffectiveChange) {
        this.store.appendSyncLog({
          trigger,
          started_at: startedAt,
          duration_ms: Date.now() - startMs,
          status: "ok",
          summary: formatSyncSummary(trigger, result),
        });
      }
      if (hasDataMutation) {
        this.collab?.recordSystemChangeCursor({
          family: "document",
          entityId: "sync",
          updatedAt: startedAt,
        });
      }
      this.store.setLastSyncedAt(startedAt);
      return result;
    } catch (err) {
      // 运行态已关的拒绝：经延迟通道记一条脱敏拒绝流水（单次去重），不落原始异常消息；
      // 其余错误保持 M5 契约（error 流水 summary 为中文错误消息）。
      if (this.runtimeClosed) {
        recordRejectOnce();
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      try {
        this.store.appendSyncLog({
          trigger,
          started_at: startedAt,
          duration_ms: Date.now() - startMs,
          status: "error",
          summary: message,
        });
      } catch {
        // 旧运行态 store 已关（切库后挂起扫描释放）：M5 error 流水写不进即放弃，
        // 不吞掉原始扫描异常、不崩在日志通道上。
      }
      throw err;
    }
  }

  /**
   * Acknowledges drift on a source document (`POST /api/documents/:id/acknowledge`):
   * updates `acknowledged_hash` to current disk sha256 (`drifted -> synced`).
   */
  async acknowledgeDocument(id: string, auth?: AuthContext): Promise<AcknowledgeDocumentResponse> {
    const runtimeDoc = this.store.getDocumentById(id);
    if (!runtimeDoc || !canActorSeeAuthor(auth, runtimeDoc.document.author_user_id)) {
      throw new CheesesError(404, "NOT_FOUND", "未找到对应的原始文档。");
    }

    const absPath = assertPathInSandbox(this.libraryRealDir, runtimeDoc.document.relative_path);
    if (!fs.existsSync(absPath)) {
      throw new CheesesError(
        404,
        "NOT_FOUND",
        `原始文档 "${runtimeDoc.document.relative_path}" 已在磁盘上不存在。`,
        {
          remediation: "等待下一次自动同步即可自动清退已缺失文档。",
        },
      );
    }

    const stat = fs.statSync(absPath);
    if (stat.size > MAX_SOURCE_FILE_BYTES) {
      throw new CheesesError(
        413,
        "PAYLOAD_TOO_LARGE",
        `原始文档 "${runtimeDoc.document.relative_path}" 体积超过 10 MB 上限。`,
      );
    }

    const rawMarkdown = fs.readFileSync(absPath, "utf8");
    const currentHash = sha256Hex(rawMarkdown);
    const updatedDoc = await this.command.acknowledgeSourceDocument(id, currentHash, auth);

    this.store.setRuntimeDocument({
      document: updatedDoc,
      content_markdown: rawMarkdown,
      wikilinks: runtimeDoc.wikilinks,
    });
    this.refreshDiscoveryForAllActiveDocuments();

    return { document: updatedDoc };
  }

  /** `GET /api/documents/tree`（契约 07 §2.2 三层钻取树 + 同构汇总表）。 */
  documentsTree(query?: DocumentsTreeQuery, actor?: ActorFilter): DocumentsTreeResponse {
    return documentsTreeProjection(this.store, this.discoverer, query, actor);
  }

  getDocumentDetail(id: string, auth?: AuthContext, ifMatch?: string): DocumentDetailResponse {
    const detail = getDocumentDetailCore(
      this.libraryRealDir,
      this.store,
      this.discoverer,
      id,
      auth,
      this.auditChain,
      ifMatch,
    );
    if (this.documentLinksResolver) {
      return {
        ...detail,
        document_links: this.documentLinksResolver(id, auth),
      };
    }
    return detail;
  }

  /** `PATCH /api/documents/:id/author`（ADR-094：未归私有目录文档作者认领或 Owner 指派）。 */
  async updateDocumentAuthor(
    id: string,
    input: PatchDocumentAuthorRequest,
    auth: AuthContext,
  ): Promise<PatchDocumentAuthorResponse> {
    return updateDocumentAuthorCore(this.store, this.command, this.collab, id, input, auth);
  }

  /** `GET /api/domains/:id/assets-tree`（ADR-090 / ADR-094：知识域剪枝关联资产目录树）。 */
  getDomainAssetsTree(domainId: string, actor?: ActorFilter): DomainAssetsTreeResponse {
    return getDomainAssetsTreeCore(this.store, this.discoverer, domainId, actor);
  }

  /**
   * 统计某黑名单前缀下移出后重新纳管的文档数（restored_docs_count 口径：
   * 该前缀下已登记且当前未拉黑的文档数）。
   */
  countRestoredDocsUnderPrefix(rawPrefix: string): number {
    const prefix = normalizeIgnorePathPrefix(rawPrefix);
    return this.store
      .listDocuments()
      .filter(
        (runtimeDoc) =>
          matchesIgnorePath(runtimeDoc.document.relative_path, prefix) &&
          !runtimeDoc.document.excluded_by_blacklist,
      ).length;
  }

  /**
   * `PATCH /api/settings/watcher`：写 `.cheeses/local-mounts.yaml` 偏好并实时启停 chokidar
   * （开启时等待 chokidar 首轮 ready，保证开关返回后事件不再被首轮吞掉）。
   */
  async setWatcherEnabled(enabled: boolean): Promise<UpdateWatcherResponse> {
    saveWatcherEnabled(this.libraryRealDir, enabled);
    await this.watcherControl?.setEnabled(enabled);
    return { watcher_enabled: this.watcherControl?.isEnabled() ?? enabled };
  }
}
