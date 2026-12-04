import { App as AntApp } from "antd";
import { useCallback, useEffect } from "react";

/**
 * 全出口未保存离开守卫（AC-R7-07 / 契约 07 §三.3，ADR-054③）：
 * - 模块级「脏会话注册表」：编辑态组件把 `dirty` 状态注册进来（卸载 / 复原时注销），
 *   守卫不依赖各页面互相感知；
 * - `useUnsavedExitGuard().guardRoute`：App 层所有路由跳转（侧导航 / ⌘K / 面包屑 /
 *   返回 / 关系对端跳转 / 抽屉全屏打开）统一收口的单点包装，脏会话存在时弹确认
 *   （文案明确列出将丢失的修改，含「未保存」字样），确认后放行单次跳转；
 * - `useUnsavedExitGuard().confirmLeaveThrough`：Drawer / Modal 等非路由出口的确认桥；
 * - `installBeforeUnloadGuard`：脏会话存在时 `window.beforeunload` `preventDefault`。
 */

/** 注册表键 → 将丢失修改的描述（如「概念「Apache Kafka」的编辑内容」）。 */
const dirtySessions = new Map<string, string>();

export function setDirtySession(id: string, subject: string | null): void {
  if (subject === null) {
    dirtySessions.delete(id);
    return;
  }
  dirtySessions.set(id, subject);
}

export function clearDirtySession(id: string): void {
  dirtySessions.delete(id);
}

export function hasDirtySessions(): boolean {
  return dirtySessions.size > 0;
}

/** 当前所有脏会话的「将丢失修改」描述列表（供确认文案逐项列出）。 */
function listDirtySubjects(): string[] {
  return [...dirtySessions.values()];
}

function buildLeaveContent(): string {
  const subjects = listDirtySubjects();
  const listing = subjects.length > 0 ? subjects.join("；") : "当前页面";
  return `以下内容尚未保存：${listing}。现在离开将丢失这些未保存的修改。`;
}

const LEAVE_OK_TEXT = "放弃修改并离开";
const LEAVE_CANCEL_TEXT = "留在本页继续编辑";

/**
 * 路由 / 弹层出口统一确认桥（modal 来自 `<AntApp>` 上下文，自动跟随深浅主题）：
 * - `guardRoute`：脏则先确认再放行单次跳转；
 * - `confirmLeaveThrough`：脏则先确认再执行 Drawer / Modal 关闭动作。
 */
export function useUnsavedExitGuard(): {
  guardRoute: <R>(navigate: (route: R) => void, route: R) => void;
  confirmLeaveThrough: (action: () => void) => void;
} {
  const { modal } = AntApp.useApp();

  const guardRoute = useCallback(
    <R>(navigate: (route: R) => void, route: R) => {
      if (!hasDirtySessions()) {
        navigate(route);
        return;
      }
      modal.confirm({
        title: "存在未保存的修改",
        content: buildLeaveContent(),
        okText: LEAVE_OK_TEXT,
        okType: "danger",
        cancelText: LEAVE_CANCEL_TEXT,
        onOk: () => navigate(route),
      });
    },
    [modal],
  );

  const confirmLeaveThrough = useCallback(
    (action: () => void) => {
      if (!hasDirtySessions()) {
        action();
        return;
      }
      modal.confirm({
        title: "存在未保存的修改",
        content: buildLeaveContent(),
        okText: LEAVE_OK_TEXT,
        okType: "danger",
        cancelText: LEAVE_CANCEL_TEXT,
        onOk: action,
      });
    },
    [modal],
  );

  return { guardRoute, confirmLeaveThrough };
}

/**
 * 编辑态组件的脏会话注册 hook：`active`（如 editMode）为 true 时以 `subject` 注册，
 * 其余情况注销；卸载时兜底注销。描述文案随 `subject` 变化自动刷新。
 */
export function useDirtySessionRegistration(
  sessionId: string,
  active: boolean,
  subject: string,
): void {
  useEffect(() => {
    if (!active) {
      setDirtySession(sessionId, null);
      return undefined;
    }
    setDirtySession(sessionId, subject);
    return () => setDirtySession(sessionId, null);
  }, [sessionId, active, subject]);
}

/**
 * `window.beforeunload` 全局兜底：脏会话存在时阻止直接关闭 / 刷新丢稿。
 * App 壳层挂载一次；事件触发时实时读取注册表，无需随脏态重装监听。
 */
export function installBeforeUnloadGuard(): () => void {
  const handler = (event: BeforeUnloadEvent) => {
    if (!hasDirtySessions()) return;
    event.preventDefault();
    event.returnValue = "";
  };
  window.addEventListener("beforeunload", handler);
  return () => window.removeEventListener("beforeunload", handler);
}
