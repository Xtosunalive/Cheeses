import type { DedupeRef } from "@cheeses/shared";
import { Typography, theme } from "antd";

/**
 * 去重候选单端引用块（v3.0 M23，自 DedupeCandidatesDrawer 拆出守单文件 ≤ 400 行红线）：
 * 概念性质状态点（ADR-078：绿=概念、琥珀=候选；列表行不显示「已确认」文字，守 UI-CHECKLIST #16）。
 */
export function DedupeRefBlock({ ref: dedupeRef }: { ref: DedupeRef }) {
  const { token } = theme.useToken();
  const natureLabel = dedupeRef.ref_kind === "concept" ? "概念" : "候选";
  return (
    <div className="min-w-0 flex-1 space-y-0.5">
      <div className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 shrink-0 rounded-full"
          style={{
            background: dedupeRef.ref_kind === "concept" ? token.colorSuccess : token.colorWarning,
          }}
        />
        <Typography.Text strong className="truncate!">
          {dedupeRef.name}
        </Typography.Text>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Typography.Text type="secondary">{natureLabel}</Typography.Text>
        {dedupeRef.domain_names.length > 0 ? (
          <Typography.Text type="secondary" className="truncate!">
            {dedupeRef.domain_names.join("、")}
          </Typography.Text>
        ) : null}
      </div>
      {dedupeRef.author_label ? (
        <Typography.Text type="secondary" className="micro block truncate!">
          {dedupeRef.author_label}
        </Typography.Text>
      ) : null}
      <Typography.Text type="secondary" className="micro block">
        证据 {dedupeRef.evidence_count}
      </Typography.Text>
    </div>
  );
}
