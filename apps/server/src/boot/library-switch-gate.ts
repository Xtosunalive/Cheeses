export interface LibrarySwitchGate {
  runWrite: <T>(fn: () => Promise<T>) => Promise<T>;
  runSwitch: <T>(fn: (waitForWritesIdle: () => Promise<void>) => Promise<T>) => Promise<T>;
}

/**
 * 单活切库与业务写请求的互斥闸门（v3.4 P0）：
 * - `while (switching)` 与 `inFlightWrites += 1` 之间无异步让出，杜绝同事件循环竞态；
 * - 已进入处理的业务写请求完成前，切库必须等待其排空；
 * - 切库进行中时，新到达的业务写请求等待切库完成后再校验 `X-Cheeses-Library-Id`。
 */
export function createLibrarySwitchGate(): LibrarySwitchGate {
  let switching = false;
  let inFlightWrites = 0;
  const switchWaiters: Array<() => void> = [];
  const writeWaiters: Array<() => void> = [];

  const notifyAll = (waiters: Array<() => void>) => {
    while (waiters.length > 0) {
      waiters.shift()?.();
    }
  };

  const waitForWritesIdle = async (): Promise<void> => {
    while (inFlightWrites > 0) {
      await new Promise<void>((resolve) => writeWaiters.push(resolve));
    }
  };

  return {
    async runWrite<T>(fn: () => Promise<T>): Promise<T> {
      while (switching) {
        await new Promise<void>((resolve) => switchWaiters.push(resolve));
      }
      inFlightWrites += 1;
      try {
        return await fn();
      } finally {
        inFlightWrites -= 1;
        if (inFlightWrites === 0) {
          notifyAll(writeWaiters);
        }
      }
    },
    async runSwitch<T>(fn: (waitWrites: () => Promise<void>) => Promise<T>): Promise<T> {
      switching = true;
      try {
        return await fn(waitForWritesIdle);
      } finally {
        switching = false;
        notifyAll(switchWaiters);
      }
    },
  };
}
