import { theme } from "antd";
import type { ReactNode } from "react";

export interface SinglePageViewProps {
  children: ReactNode;
  sidePanel: ReactNode;
  rightInsetPx?: number;
}

export function SinglePageView({ children, sidePanel, rightInsetPx = 0 }: SinglePageViewProps) {
  const { token } = theme.useToken();

  return (
    <div
      className="flex h-full min-h-0 flex-1 overflow-hidden"
      style={{ background: token.colorBgContainer }}
    >
      <div
        className="min-w-0 flex-1 overflow-y-auto px-6 py-5 transition-[padding] duration-200"
        style={rightInsetPx > 0 ? { paddingRight: rightInsetPx + 24 } : undefined}
      >
        <div className="mx-auto max-w-[760px] space-y-5">{children}</div>
      </div>
      {sidePanel}
    </div>
  );
}
