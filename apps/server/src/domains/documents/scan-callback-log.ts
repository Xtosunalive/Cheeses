import type { SyncLogTrigger } from "@cheeses/shared";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * v3.7 W2 扫描完成回调失败持久记录（ADR-119：晚到写入拒绝并记日志，自 `service.ts` 拆出）：
 * - 只记固定描述与安全错误码（CheesesError.code，其余统一 INTERNAL_ERROR），绝不落
 *   原始异常消息——异常文本可能含绝对路径与笔记正文；
 * - 优先写本库 sync_logs；旧运行态 store 已关（切库后挂起回调释放）时经注入的延迟通道
 *   写**原库** sync_logs（由 `app.closeRuntimeSafe` 注入：当前同库用当前新 store，否则
 *   core 对原库现有 index.sqlite 极小写入）——不静默、不写另一库、不重开运行态、不建文件。
 */

/** 扫描完成回调（v3.7 回调列表化）：按注册顺序执行，失败隔离只记固定描述与安全错误码。 */
export interface AfterScanCallback {
  readonly name: string;
  readonly run: () => void | Promise<void>;
}

export interface DelayedSyncLogEntry {
  readonly trigger: SyncLogTrigger;
  readonly started_at: string;
  readonly duration_ms: number;
  readonly status: "ok" | "error";
  readonly summary: string;
}

export function recordScanCallbackFailure(input: {
  readonly store: Pick<ReadModelStore, "appendSyncLog">;
  readonly trigger: SyncLogTrigger;
  readonly startedAt: string;
  readonly callbackName: string;
  readonly code: string;
  /** 运行态已关闭时由组合根注入的延迟通道（写原库 sync_logs）；未注入则放弃。 */
  readonly delayedLog?: (entry: DelayedSyncLogEntry) => void;
  readonly runtimeClosed?: boolean;
}): void {
  const summary = `扫描后回调 ${input.callbackName} 失败（${input.code}），将在下次有效扫描重试。`;
  if (input.runtimeClosed) {
    input.delayedLog?.({
      trigger: input.trigger,
      started_at: input.startedAt,
      duration_ms: 0,
      status: "error",
      summary,
    });
    return;
  }
  try {
    input.store.appendSyncLog({
      trigger: input.trigger,
      started_at: input.startedAt,
      duration_ms: 0,
      status: "error",
      summary,
    });
  } catch {
    input.delayedLog?.({
      trigger: input.trigger,
      started_at: input.startedAt,
      duration_ms: 0,
      status: "error",
      summary,
    });
  }
}

/**
 * 运行态关闭的拒绝流水：同一次关闭重复拒绝（入口 / 收尾 / 捕获）经 `state` 去重，至多
 * 一条 `EVIDENCE_RUNTIME_CLOSED`；与各回调自身的失败流水互不挤占、可区分。
 */
export function recordRuntimeClosedRejectOnce(input: {
  readonly store: Pick<ReadModelStore, "appendSyncLog">;
  readonly delayedLog?: (entry: DelayedSyncLogEntry) => void;
  readonly runtimeClosed: boolean;
  readonly state: { recorded: boolean };
  readonly trigger: SyncLogTrigger;
  readonly startedAt: string;
  readonly code: string;
}): void {
  if (input.state.recorded) return;
  input.state.recorded = true;
  const summary = `晚到同步已拒绝（${input.code}），该知识库运行态已关闭。`;
  if (input.runtimeClosed) {
    input.delayedLog?.({
      trigger: input.trigger,
      started_at: input.startedAt,
      duration_ms: 0,
      status: "error",
      summary,
    });
    return;
  }
  try {
    input.store.appendSyncLog({
      trigger: input.trigger,
      started_at: input.startedAt,
      duration_ms: 0,
      status: "error",
      summary,
    });
  } catch {
    input.delayedLog?.({
      trigger: input.trigger,
      started_at: input.startedAt,
      duration_ms: 0,
      status: "error",
      summary,
    });
  }
}
