import { theme } from "antd";
import type { CSSProperties } from "react";

/** Shared label/caption styles for concept editor fields (AntD token colors). */
export function useFieldLabelStyle(): CSSProperties {
  const { token } = theme.useToken();
  return { color: token.colorTextSecondary };
}

export function useMutedStyle(): CSSProperties {
  const { token } = theme.useToken();
  return { color: token.colorTextTertiary };
}

export function RequiredMark() {
  const { token } = theme.useToken();
  return (
    <span style={{ color: token.colorError }} aria-hidden="true">
      {" *"}
    </span>
  );
}
