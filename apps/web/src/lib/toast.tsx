import { App as AntApp, theme } from "antd";
import { type ReactNode, useEffect } from "react";

const SUCCESS_DURATION_SECONDS = 3.5;
const INFO_DURATION_SECONDS = 3.5;
const WARNING_DURATION_SECONDS = 4.5;
const ERROR_DURATION_SECONDS = 4.5;

type ToastLevel = "success" | "error" | "info" | "warning";

interface ToastApi {
  success: (content: ReactNode) => void;
  error: (content: ReactNode) => void;
  info: (content: ReactNode) => void;
  warning: (content: ReactNode) => void;
}

let boundApi: ToastApi | null = null;

function bindToastApi(api: ToastApi | null): void {
  boundApi = api;
}

function emit(level: ToastLevel, content: ReactNode): void {
  boundApi?.[level](<span data-testid="app-toast">{content}</span>);
}

/**
 * Unified auto-dismissing Toast facade (ADR-037). Every message is wrapped in
 * a `data-testid="app-toast"` span so E2E suites can locate feedback reliably.
 * Top-right placement keeps the main working area free of full-width banners.
 */
export const toast = {
  success: (content: ReactNode) => emit("success", content),
  error: (content: ReactNode) => emit("error", content),
  info: (content: ReactNode) => emit("info", content),
  warning: (content: ReactNode) => emit("warning", content),
};

/**
 * Renders nothing; binds the themed notification instance provided by the
 * AntD `<App>` context into the module-level `toast` facade. Must be mounted
 * inside `<AntApp>`. Falls back to a no-op when the context is unavailable
 * (e.g. static SSR markup in unit tests).
 */
export function ToastApiBinding(): null {
  const { notification } = AntApp.useApp();
  const { token } = theme.useToken();

  useEffect(() => {
    if (!notification) {
      return undefined;
    }
    // AntD 6：notification.message 已废弃改 title；实心 colorBgElevated 背景消除浅色半透明透字
    const emitToast = (level: ToastLevel, duration: number) => (content: ReactNode) =>
      notification[level]({
        title: content,
        placement: "topRight",
        duration,
        style: { backgroundColor: token.colorBgElevated },
      });
    const api: ToastApi = {
      success: emitToast("success", SUCCESS_DURATION_SECONDS),
      error: emitToast("error", ERROR_DURATION_SECONDS),
      info: emitToast("info", INFO_DURATION_SECONDS),
      warning: emitToast("warning", WARNING_DURATION_SECONDS),
    };
    bindToastApi(api);
    return () => bindToastApi(null);
  }, [notification, token]);

  return null;
}
