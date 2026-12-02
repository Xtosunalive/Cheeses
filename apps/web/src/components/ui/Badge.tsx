import { cn } from "@/lib/cn";
import { type SemanticTone, TONE_STYLE_VARS } from "@/lib/status-display";
import type { HTMLAttributes } from "react";

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: SemanticTone;
}

export function Badge({ tone = "slate", className, style, ...props }: BadgeProps) {
  const vars = TONE_STYLE_VARS[tone];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-[5px] px-2 py-0.5 t-12 font-medium whitespace-nowrap",
        className,
      )}
      style={{
        backgroundColor: vars.bg,
        borderWidth: "0.5px",
        borderStyle: "solid",
        borderColor: vars.border,
        color: vars.text,
        ...style,
      }}
      {...props}
    />
  );
}
