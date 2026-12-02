import type { ReactNode } from "react";

export interface SinglePageViewProps {
  children: ReactNode;
  sidePanel: ReactNode;
  rightInsetPx?: number;
}

export function SinglePageView({ children, sidePanel, rightInsetPx = 0 }: SinglePageViewProps) {
  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden bg-[var(--surface-canvas)]">
      <div
        className="flex-1 min-w-0 overflow-y-auto px-6 py-5 transition-[padding] duration-200"
        style={rightInsetPx > 0 ? { paddingRight: rightInsetPx + 24 } : undefined}
      >
        <div className="mx-auto max-w-[760px] space-y-5">{children}</div>
      </div>
      {sidePanel}
    </div>
  );
}
