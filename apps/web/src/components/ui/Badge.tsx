import type { SemanticTone } from "@/lib/status-display";
import { Tag } from "antd";
import type { HTMLAttributes } from "react";

const TONE_TO_ANT_COLOR: Record<SemanticTone, string> = {
  slate: "default",
  indigo: "geekblue",
  grass: "green",
  amber: "gold",
  red: "red",
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: SemanticTone;
}

export function Badge({ tone = "slate", className, style, children, ...rest }: BadgeProps) {
  return (
    <Tag
      color={TONE_TO_ANT_COLOR[tone]}
      className={className}
      style={{ marginInlineEnd: 0, ...style }}
      {...rest}
    >
      {children}
    </Tag>
  );
}
