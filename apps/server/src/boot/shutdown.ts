/**
 * 优雅停机时序（M18 / ADR-094③ / v2.0.md §一.4）：修正旧顺序
 * `watcher.close() → collab.close() → server.close()` 的断库竞态——旧顺序先关协作库再等
 * 在途请求排空，在途写会撞上已关闭的 collab.sqlite。
 *
 * 目标顺序（依赖注入全可观测，供 `test/core/m18-shutdown-and-isolation.test.ts` 断言）：
 * 1. `server.close()` 停止接收新连接，限时（默认 10s）等待在途请求排空；
 * 2. 排空超时 → 立即强制退出（exit code 1，跳过后续收尾，防僵死）；
 * 3. 排空完成 → `watcher.close()`（先停文件监听，杜绝新扫描写）→ `collab.close()`；
 * 4. 正常退出码 0。
 * 重复信号幂等：首个信号后的再次调用直接忽略。
 */

/** 最小结构化 server 面：兼容 node:http / node:http2 Server 与 `@hono/node-server` 的 ServerType 联合。 */
interface GracefulShutdownServer {
  close(onClosed?: (err?: Error) => void): unknown;
}

const shuttingDownServers = new WeakSet<GracefulShutdownServer>();

export interface GracefulShutdownDeps {
  /** Node HTTP server（`@hono/node-server` serve() 返回值），仅消费 `close(cb)`。 */
  readonly server: GracefulShutdownServer;
  readonly watcher: { readonly close: () => Promise<void> | void };
  readonly collab: { readonly close: () => void };
  readonly store?: { readonly close?: () => void };
  readonly releaseLock?: () => void;
  /** 在途请求排空限时（毫秒），缺省 10_000。 */
  readonly drainTimeoutMs?: number;
  readonly log: (message: string) => void;
  readonly exit: (code: number) => void;
  /** 可观测事件序列（测试断言用；生产可不传）。 */
  readonly events?: string[];
}

const DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS = 10_000;

function pushEvent(events: string[] | undefined, name: string): void {
  events?.push(name);
}

export function performGracefulShutdown(deps: GracefulShutdownDeps): void {
  const events = deps.events;
  if (shuttingDownServers.has(deps.server) || events?.includes("shutdown:start")) {
    return;
  }
  shuttingDownServers.add(deps.server);
  pushEvent(events, "shutdown:start");
  const drainTimeoutMs = deps.drainTimeoutMs ?? DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS;
  let finishing = false;

  const finishAfterDrain = (): void => {
    if (finishing) return;
    finishing = true;
    pushEvent(events, "drained");
    void Promise.resolve(deps.watcher.close()).finally(() => {
      pushEvent(events, "watcher.closed");
      deps.store?.close?.();
      deps.collab.close();
      deps.releaseLock?.();
      pushEvent(events, "collab.closed");
      deps.log("[cheeses] 服务端已优雅关闭（在途请求已排空，collab.sqlite 已安全落盘）");
      pushEvent(events, "exit:0");
      deps.exit(0);
    });
  };

  // 先设限时强制退出哨兵（unref 不阻塞事件循环），再停止接收新连接；close 回调只在
  // 全部连接结束时触发。哨兵先于 close 声明，假依赖同步回调路径同样安全。
  const forceTimer = setTimeout(() => {
    if (finishing) return;
    finishing = true;
    pushEvent(events, "drain-timeout");
    deps.log(`[cheeses] 在途请求未在 ${drainTimeoutMs}ms 内排空，强制退出`);
    pushEvent(events, "exit:1");
    deps.exit(1);
  }, drainTimeoutMs);
  forceTimer.unref();
  pushEvent(events, "server.closing");
  deps.server.close(() => {
    clearTimeout(forceTimer);
    finishAfterDrain();
  });
}
