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
import { scanLibraryCore } from "./scan.js";
import { refreshDiscoveryForAllActiveDocuments } from "./scanner.js";
import { documentsTreeProjection } from "./tree.js";
import type { WatcherControl } from "./watcher.js";

/**
 * Documents domain facade (Query side + scan orchestration). Public method signatures are
 * the domain contract; the heavy kernels live in the sibling modules (`scanner` / `scan` /
 * `tree` / `detail` / `watcher`) and all truth writes go exclusively through `CommandService`.
 */

const SYNC_TRIGGER_SUMMARY_PREFIX: Record<SyncLogTrigger, string> = {
  boot: "启动同步",
  watcher: "自动同步",
  manual_calibrate: "手动校准",
  blacklist_change: "排除目录变更",
};

/** 中文紧凑同步摘要（sync_logs，契约 06 §五.7）：仅输出扫描基数与非零变化项，去零值噪声。 */
function formatSyncSummary(trigger: SyncLogTrigger, result: ScanLibraryResponse): string {
  const prefix = SYNC_TRIGGER_SUMMARY_PREFIX[trigger];
  const parts: string[] = [`扫描 ${result.scanned_docs} 篇`];
  if (result.drifted_count > 0) {
    parts.push(`漂移 ${result.drifted_count} 篇`);
  }
  if (result.auto_moved_docs.length > 0) {
    parts.push(`移动 ${result.auto_moved_docs.length} 篇`);
  }
  if (result.auto_removed_docs.length > 0) {
    parts.push(`移除 ${result.auto_removed_docs.length} 篇`);
  }
  if (result.auto_cleaned_relations.length > 0) {
    parts.push(`清理关系 ${result.auto_cleaned_relations.length} 条`);
  }
  if (result.pending_count > 0) {
    parts.push(`待确认 ${result.pending_count} 项`);
  }
  return `${prefix}完成：${parts.join("，")}`;
}

/** 轻量状态指纹：用于识别 watcher 补跑轮是否真有状态变动，避免单次文件操作刷出两条冗余流水。 */
function computeSyncStateFingerprint(store: ReadModelStore): string {
  const docs = store
    .listDocuments()
    .map(
      (d) =>
        `${d.document.id}|${d.document.relative_path}|${d.document.content_hash}|${d.document.status}|${d.document.excluded_by_blacklist ? 1 : 0}`,
    )
    .sort()
    .join(";");
  const concepts = [...store.conceptsById.values()]
    .map((c) => `${c.concept.id}|${c.file_sha256}|${c.concept.format_status}`)
    .sort()
    .join(";");
  const relations = store
    .listRelations()
    .map((r) => r.id)
    .sort()
    .join(",");
  const pending = [...store.pendingConcepts.keys()].sort().join(",");
  return `${docs}#${concepts}#${relations}#${pending}`;
}

export class DocumentService {
  private readonly libraryRealDir: string;
  private readonly store: ReadModelStore;
  private readonly command: CommandService;
  private readonly discoverer: DiscovererPort;
  private readonly collab?: CollabSqliteEngine;
  private readonly auditChain?: AuditChainManager;
  private watcherControl: WatcherControl | null = null;
  private afterScanHook?: () => void | Promise<void>;
  private documentLinksResolver?: (docId: string, actor?: ActorFilter) => DocumentResolvedLink[];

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

  /** Composition root wires post-scan/refresh hook (e.g. document link index refresh) without domain cycles. */
  setAfterScanHook(hook: () => void | Promise<void>): void {
    this.afterScanHook = hook;
  }

  /** Composition root wires document link resolver for GET /api/documents/:id. */
  setDocumentLinksResolver(
    resolver: (docId: string, actor?: ActorFilter) => DocumentResolvedLink[],
  ): void {
    this.documentLinksResolver = resolver;
  }

  refreshDiscoveryForAllActiveDocuments(): void {
    refreshDiscoveryForAllActiveDocuments(this.libraryRealDir, this.store, this.discoverer);
    void this.afterScanHook?.();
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
    const beforeFingerprint = trigger !== "boot" ? computeSyncStateFingerprint(this.store) : "";
    try {
      const result = await this.scanLibrary();
      await this.afterScanHook?.();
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
      const message = err instanceof Error ? err.message : String(err);
      this.store.appendSyncLog({
        trigger,
        started_at: startedAt,
        duration_ms: Date.now() - startMs,
        status: "error",
        summary: message,
      });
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
