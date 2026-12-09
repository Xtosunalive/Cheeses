import type { DedupeAmbiguityReason } from "@cheeses/shared";
import { Alert } from "antd";

/**
 * 去重候选歧义原因提示（v3.1 返工轮 2 样稿：按 `ambiguity_reasons` 分项人话展示，
 * 替代「短英文词或跨知识域」或式拼接——实际命中哪个原因就显示哪句）。
 */
const REASON_NOTICES: Record<DedupeAmbiguityReason, string> = {
  short_english_term: "短英文词易撞义，禁批量合并，请展开对比后逐条裁决",
  cross_domain: "两端不在同一知识域，禁批量合并，请展开对比后逐条裁决",
};

export function ambiguityNoticeText(reasons: readonly DedupeAmbiguityReason[]): string {
  return reasons.map((reason) => REASON_NOTICES[reason]).join("；");
}

export function DedupeAmbiguityNotice({ reasons }: { reasons: readonly DedupeAmbiguityReason[] }) {
  if (reasons.length === 0) return null;
  return <Alert type="warning" showIcon title={ambiguityNoticeText(reasons)} />;
}
