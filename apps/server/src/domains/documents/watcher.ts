import path from "node:path";
import type { IgnorePathEntry, ScanLibraryResponse, SyncLogTrigger } from "@cheeses/shared";
import { type FSWatcher, watch } from "chokidar";
import type { CommandService } from "../../core/command.js";
import {
  getCorrelationContext,
  newCorrelationId,
  newRequestId,
  runWithCorrelationContext,
} from "../../core/correlation-context.js";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";

/**
 * chokidar 实时目录监听（AC-R1-04 / EC-11 / ADR-058）：
 * - 系统隐藏目录（.git/、.obsidian/、.cheeses/ 与任意 `.` 开头段）与 `ontology/` 系统账本目录
 *   （`sources.yaml` 每次扫描均刷新 `last_scanned_at`，忽略可杜绝补偿轮自写漂移 EC-11）叠加用户黑名单予以忽略；
 * - **监听 `concepts/` 目录**：用户在 Obsidian 外部删除或手改概念页 `.md` 时实时触发同步清退（ADR-058）；
 * - add / change / unlink / unlinkDir 事件归集 → `300ms` 防抖（新事件重置计时）；
 * - 触发前检查 `1500ms` 自写抑制窗口（`command.getLastWriteAtMs()`）丢弃由本服务
 *   自己落盘引发的事件轮次，防止监听死循环风暴（EC-11）；
 * - 活性补偿（AC-R1-04）：被抑制丢弃（或因上一轮在途丢弃）的轮次会排一次「窗口关闭后
 *   补偿轮」（延迟 = 距窗口关闭剩余时间 + 100ms 余量）——真实用户改文即使事件全部落
 *   在抑制窗内且此后无新事件，也会在窗口关闭后被恰好一轮全量同步收口，绝不无限期延迟；
 *   每次真正执行的同步会清掉待补偿标记，因此 watcher 轮次恒有界、无风暴；
 * - 触发注入的 `runSync("watcher")`（即 `DocumentService.runSyncedScan`）。
 */

/** 事件防抖窗口（新事件重置计时）。 */
const WATCHER_DEBOUNCE_MS = 300;
/** 删除/移出事件（unlink / unlinkDir）的快速防抖窗口，缩短移入排除目录后的收口延迟。 */
const WATCHER_UNLINK_DEBOUNCE_MS = 100;
/** EC-11 自写抑制窗口：Command 落盘后该时长内的事件轮次整轮丢弃。 */
const SELF_WRITE_SUPPRESSION_MS = 1500;
/** 补偿轮在抑制窗关闭后追加的余量（确保触发时窗口必然已关闭）。 */
const COMPENSATION_MARGIN_MS = 100;

/** watcher 运行时控制面（供 DocumentService 设置开关与 settings 路由同步黑名单监听）。 */
export interface WatcherControl {
  isEnabled(): boolean;
  setEnabled(enabled: boolean): Promise<void>;
  /** 黑名单增删后刷新监听集合（Linux native-per-directory 需重挂解封目录监视器）。 */
  onIgnorePathsChanged(): Promise<void>;
}

export interface LibraryWatcherOptions {
  readonly libraryRealDir: string;
  readonly command: CommandService;
  /** 黑名单提供方（组合根注入 `() => store.getOntology().ignore_paths`）。 */
  readonly getIgnorePaths: () => readonly IgnorePathEntry[];
  /** 同步入口（组合根注入 `documents.runSyncedScan`）。 */
  readonly runSync: (trigger: SyncLogTrigger) => Promise<ScanLibraryResponse>;
  /** 初始监听偏好（来自 `.cheeses/local-mounts.yaml`，默认 true）。 */
  readonly enabled?: boolean;
}

export class LibraryWatcher implements WatcherControl {
  private readonly options: LibraryWatcherOptions;
  private ignorePaths: readonly IgnorePathEntry[];
  private enabled: boolean;
  private closed = false;
  private watching = false;
  private fsWatcher: FSWatcher | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlightSync: Promise<void> | null = null;
  /** chokidar 首轮扫描完成（ready）门闩：ready 前落盘的文件只会被首轮吞掉而不发事件。 */
  private readyHandle: { promise: Promise<void>; resolve: () => void } | null = null;
  private readySettleTimer: ReturnType<typeof setTimeout> | null = null;
  /** 被抑制丢弃的轮次是否有待补偿（补偿轮只排一个，真正同步时清零）。 */
  private dropsPending = false;
  private compensationTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: LibraryWatcherOptions) {
    this.options = options;
    this.enabled = options.enabled ?? true;
    this.ignorePaths = options.getIgnorePaths();
  }

  /** 监听偏好状态（组合根在 boot 同步完成后按此状态决定是否真正 start）。 */
  isEnabled(): boolean {
    return this.enabled && !this.closed;
  }

  async setEnabled(enabled: boolean): Promise<void> {
    if (this.closed) {
      return;
    }
    this.enabled = enabled;
    if (enabled) {
      this.startWatching();
      await this.readyHandle?.promise;
      // 关窗期对账（AC-R1-04 活性，QA 12⑨）：`ignoreInitial: true` 使关闭监听期间已在盘上的
      // 变更不产生任何事件，重开监听后立即排一次全量同步兜底。走既有 runSync("watcher")
      // 串行队列：幂等、受 inFlight 守卫、恰逢抑制窗则由补偿轮在窗口关闭后收口——轮次恒有界。
      void this.fireSync();
    } else {
      await this.stopWatching();
    }
  }

  /**
   * Starts watching (only when enabled) and resolves AFTER chokidar's initial scan completes
   * (`ready`)：组合根在 boot 同步完成后调用；在 ready 前写入的文件会被首轮扫描吞掉而不发
   * 事件，故调用方应 await 本方法后再继续（AC-R1-04 竞态防护）。
   *
   * 与 `setEnabled(true)` 不同，此处**不排对账同步**：初始 start() 紧随 boot 全量同步
   * （runSyncedScan("boot")）之后执行，盘上不存在未对账变更。
   */
  async start(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.startWatching();
    await this.readyHandle?.promise;
  }

  /** Async teardown: clears pending debounce/compensation timers and awaits chokidar close. */
  async close(): Promise<void> {
    this.closed = true;
    this.clearDebounceTimer();
    this.clearCompensationTimer();
    this.clearReadySettleTimer();
    this.dropsPending = false;
    const watcher = this.fsWatcher;
    this.fsWatcher = null;
    this.watching = false;
    this.readyHandle?.resolve();
    this.readyHandle = null;
    if (watcher) {
      try {
        await watcher.close();
      } catch {
        // 收尾失败不阻断关停流程
      }
    }
  }

  /** Re-reads the user blacklist from the provider. */
  refreshIgnorePaths(): void {
    this.ignorePaths = this.options.getIgnorePaths();
  }

  /**
   * 黑名单增删后刷新监听：Linux/CI 下 chokidar 采用 `native-per-directory`，启动时被忽略的
   * 目录从未挂载监视器，移出黑名单后必须安全重启 watcher 重建目录监视树（P1 #2）。
   */
  async onIgnorePathsChanged(): Promise<void> {
    this.refreshIgnorePaths();
    if (this.closed || !this.enabled || !this.watching) {
      return;
    }
    await this.stopWatching();
    if (this.closed || !this.enabled) {
      return;
    }
    this.startWatching();
    await this.readyHandle?.promise;
  }

  private startWatching(): void {
    if (this.watching || this.closed || !this.enabled) {
      return;
    }
    this.refreshIgnorePaths();

    const watcher = watch(this.options.libraryRealDir, {
      ignoreInitial: true,
      followSymlinks: false,
      awaitWriteFinish: {
        stabilityThreshold: 250,
        pollInterval: 50,
      },
      ignored: (candidatePath: string) => this.isIgnoredPath(candidatePath),
    });

    let resolveReady: () => void = () => undefined;
    this.readyHandle = {
      promise: new Promise<void>((resolve) => {
        resolveReady = resolve;
      }),
      resolve: () => resolveReady(),
    };

    watcher.on("ready", () => {
      // macOS FSEvents 在高并发负载下 ready 触发后内核流注册存在数十毫秒窗口，
      // 留 150ms 稳态余量后再放行 ready 门闩，杜绝起服瞬间首条文件变更漏接。
      const settleMs = process.platform === "darwin" ? 150 : 0;
      if (settleMs === 0) {
        this.readyHandle?.resolve();
        return;
      }
      this.clearReadySettleTimer();
      this.readySettleTimer = setTimeout(() => {
        this.readySettleTimer = null;
        this.readyHandle?.resolve();
      }, settleMs);
    });
    watcher.on("add", (filePath: string) => this.onFsEvent(filePath));
    watcher.on("addDir", (filePath: string) => this.onFsEvent(filePath));
    watcher.on("change", (filePath: string) => this.onFsEvent(filePath));
    watcher.on("unlink", (filePath: string) =>
      this.onFsEvent(filePath, WATCHER_UNLINK_DEBOUNCE_MS),
    );
    watcher.on("unlinkDir", (filePath: string) =>
      this.onFsEvent(filePath, WATCHER_UNLINK_DEBOUNCE_MS),
    );
    watcher.on("error", () => {
      // 单次监听错误不阻断服务（下一轮文件事件会重新触发同步）
    });

    this.fsWatcher = watcher;
    this.watching = true;
  }

  private async stopWatching(): Promise<void> {
    this.clearDebounceTimer();
    this.clearCompensationTimer();
    this.clearReadySettleTimer();
    this.dropsPending = false;
    const watcher = this.fsWatcher;
    this.fsWatcher = null;
    this.readyHandle?.resolve();
    this.readyHandle = null;
    if (!this.watching && !watcher) {
      return;
    }
    this.watching = false;
    if (watcher) {
      try {
        await watcher.close();
      } catch {
        // 关闭句柄失败不阻断热切换
      }
    }
  }

  /** 忽略系统隐藏段（.*）、ontology/ 账本目录（防 EC-11 自写循环）与用户黑名单；放开 concepts/ 实时同步（ADR-058）。 */
  private isIgnoredPath(candidateAbsPath: string): boolean {
    const rel = path.relative(this.options.libraryRealDir, candidateAbsPath);
    if (rel.length === 0) {
      return false;
    }
    const relPosix = rel.split(path.sep).join("/");
    if (relPosix.includes("\0") || relPosix.startsWith("/")) {
      return true;
    }
    const segments = relPosix.split("/").filter((s) => s.length > 0);
    if (segments[0]?.toLowerCase() === "ontology") {
      return true;
    }
    for (const seg of segments) {
      if (seg === "." || seg === ".." || seg.startsWith(".")) {
        return true;
      }
    }
    this.refreshIgnorePaths();
    return isBlacklistedRelPath(relPosix, this.ignorePaths);
  }

  private clearDebounceTimer(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private clearCompensationTimer(): void {
    if (this.compensationTimer !== null) {
      clearTimeout(this.compensationTimer);
      this.compensationTimer = null;
    }
  }

  private clearReadySettleTimer(): void {
    if (this.readySettleTimer !== null) {
      clearTimeout(this.readySettleTimer);
      this.readySettleTimer = null;
    }
  }

  /**
   * 按路径自写抑制（v2.3 M21，契约 06 §三.1）：仅抑制 `CommandService` 刚写过的同路径
   * （如 `concepts/` 或 `ontology/`），不再误伤紧随扫盘的用户 `.md` 改文/改名。
   */
  private onFsEvent(absPath: string, delayMs: number = WATCHER_DEBOUNCE_MS): void {
    if (this.closed || !this.enabled || !this.watching) {
      return;
    }
    const relPosix = path
      .relative(this.options.libraryRealDir, absPath)
      .split(path.sep)
      .join("/")
      .replace(/^\/+/, "");
    const lastPathWriteAt = this.options.command.getPathWriteAtMs(relPosix);
    const remainingMs = SELF_WRITE_SUPPRESSION_MS - (Date.now() - lastPathWriteAt);
    if (remainingMs > 0) {
      this.markDroppedRound(remainingMs);
      return;
    }
    this.scheduleSync(delayMs);
  }

  /**
   * Event fan-in: every event resets the 300ms debounce window (new events restart it).
   * 只负责排时；是否真正同步由 {@link fireSync} 在触发时统一裁决（抑制/在途/补偿）。
   */
  private scheduleSync(delayMs: number = WATCHER_DEBOUNCE_MS): void {
    if (this.closed || !this.enabled || !this.watching) {
      return;
    }
    this.clearDebounceTimer();
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.fireSync();
    }, delayMs);
  }

  /**
   * 记一笔「本轮被丢弃，待窗口关闭后补偿」并确保至多排一个补偿轮。
   * 延迟 = 距抑制窗关闭的剩余时间 + 余量：既不提前闯窗重试（EC-11 不弱化），
   * 又保证同路径在窗口关闭后被立即收口（AC-R1-04 活性，≤2s 内完成同步）。
   */
  private markDroppedRound(remainingMs: number = SELF_WRITE_SUPPRESSION_MS): void {
    this.dropsPending = true;
    if (this.compensationTimer !== null) {
      return;
    }
    this.compensationTimer = setTimeout(() => {
      this.compensationTimer = null;
      void this.fireSync();
    }, Math.max(remainingMs, 0) + COMPENSATION_MARGIN_MS);
  }

  private async fireSync(): Promise<void> {
    if (this.closed || !this.enabled || !this.watching) {
      return;
    }
    if (this.inFlightSync) {
      // 上一轮同步仍在串行队列中执行：本轮丢弃并排补偿轮；
      // 若在途同步已覆盖全部积压变动，补偿轮只是一次幂等空扫（轮次恒有界，无风暴）。
      this.markDroppedRound(COMPENSATION_MARGIN_MS);
      return;
    }
    // 真正执行的同步覆盖全库积压变动：清掉待补偿状态与已排的补偿轮。
    this.dropsPending = false;
    this.clearCompensationTimer();
    // v2.1 M19（契约 07 §2.5）：watcher 自动扫盘无外部触发源——chokidar 事件轮上下文缺失
    // 时自生 `request_id + correlation_id` 贯穿本轮扫描日志与审计；HTTP 触发路径（设置页
    // 开关对账轮）已有请求上下文，判空后才包裹、绝不覆盖既有关联链。
    const runScan = (): Promise<ScanLibraryResponse> => this.options.runSync("watcher");
    const context = getCorrelationContext();
    const sync = (
      context
        ? runScan()
        : runWithCorrelationContext(
            { requestId: newRequestId(), correlationId: newCorrelationId() },
            runScan,
          )
    )
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => {
        this.inFlightSync = null;
      });
    this.inFlightSync = sync;
    await sync;
  }
}
