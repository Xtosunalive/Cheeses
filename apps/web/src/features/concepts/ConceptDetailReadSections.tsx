import {
  DetailSectionLabel,
  KeyPointsList,
  PropertyList,
} from "@/components/shell/DetailPrimitives";
import { theme } from "antd";

export { DetailSectionLabel, PropertyList };

/**
 * v1.4 概念详情文档流阅读态（契约 07 §三.1 / ADR-075 / ADR-084）：模块去卡化——
 * 简介与要点以「节标题 + 内容」平铺主画布，靠留白与节题弱容器感区隔；
 * 原语收口至 `@/components/shell/DetailPrimitives`，供概念详情与轻阅读卡共用。
 */

export function SummaryBox({ summary }: { summary: string }) {
  const { token } = theme.useToken();

  return (
    <section className="space-y-2" data-testid="concept-summary-section">
      <DetailSectionLabel label="简介" />
      {summary.trim() ? (
        <p className="m-0" style={{ color: token.colorText }}>
          {summary}
        </p>
      ) : (
        <p className="m-0" style={{ color: token.colorTextTertiary }}>
          暂无简介
        </p>
      )}
    </section>
  );
}

export function KeyPointsBox({ keyPoints }: { keyPoints: string[] }) {
  return (
    <section className="space-y-2">
      <DetailSectionLabel
        label="核心要点"
        meta={keyPoints.length > 0 ? keyPoints.length : undefined}
      />
      <KeyPointsList keyPoints={keyPoints} emptyText="暂无核心要点" testId="read-key-points-list" />
    </section>
  );
}
