import { App as AntApp } from "antd";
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

  useEffect(() => {
    if (!notification) {
      return undefined;
    }
    const api: ToastApi = {
      success: (content) =>
        notification.success({
          message: content,
          placement: "topRight",
          duration: SUCCESS_DURATION_SECONDS,
        }),
      error: (content) =>
        notification.error({
          message: content,
          placement: "topRight",
          duration: ERROR_DURATION_SECONDS,
        }),
      info: (content) =>
        notification.info({
          message: content,
          placement: "topRight",
          duration: INFO_DURATION_SECONDS,
        }),
      warning: (content) =>
        notification.warning({
          message: content,
          placement: "topRight",
          duration: WARNING_DURATION_SECONDS,
        }),
    };
    bindToastApi(api);
    return () => bindToastApi(null);
  }, [notification]);

  return null;
}
