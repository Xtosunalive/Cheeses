import { ConceptStatusBadge } from "@/components/shell/StatusBadge";
import { BookOutlined, TagOutlined } from "@ant-design/icons";
import type { ConceptCard } from "@cheeses/shared";
import { Alert, Card, Tag, Tooltip, Typography, theme } from "antd";
import type { CSSProperties } from "react";

const CARD_TAG_LIMIT = 3;

export interface ConceptCardItemProps {
  card: ConceptCard;
  showCrossDocBadge?: boolean;
  onClick: () => void;
}

/**
 * 概念列表单卡（ADR-045 对齐 auto-ontology `TermCard`）：
 * 卡头（名称/别名/标签/状态徽标）+ 三态主体（格式异常 / 待确认摘录 / 已确认简介与要点）
 * + 底部四格结构化指标条。仅由概念库列表渲染链复用，不承载任何写动作。
 */
export function ConceptCardItem({
  card,
  showCrossDocBadge = false,
  onClick,
}: ConceptCardItemProps) {
  const { token } = theme.useToken();
  const isInvalid = card.format_status === "invalid";
  const isPending = card.certification === "pending";
  const shownTags = card.tags.slice(0, CARD_TAG_LIMIT);
  const hiddenTagCount = Math.max(0, card.tags.length - shownTags.length);

  const metricCellBorders = (index: number): CSSProperties =>
    index < 3
      ? {
          borderRight: `1px solid ${token.colorBorderSecondary}`,
        }
      : {};

  // C-05: one merged metrics layer — full domain term + value, each metric stated exactly once.
  const metrics = [
    { label: "核心要点", value: card.key_points_preview.length },
    { label: "自由属性", value: card.properties_count },
    { label: "关联关系", value: card.relations_count },
    { label: "来源出处", value: card.evidence_count },
  ];

  return (
    <Card
      hoverable
      size="small"
      onClick={onClick}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onClick();
        }
      }}
      data-testid="concept-card"
      data-concept-name={card.name}
      data-certification={card.certification}
      data-format-status={card.format_status}
      styles={{ body: { padding: "16px 18px" } }}
      className="cursor-pointer"
    >
      <div className="space-y-3">
        {/* Card header: aligned to auto-ontology TermCard */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <div className="flex min-w-0 items-center gap-2">
              <BookOutlined
                className="shrink-0"
                style={{ color: token.colorTextTertiary }}
                aria-hidden="true"
              />
              <Typography.Title level={4} className="truncate">
                {card.name}
              </Typography.Title>
            </div>
            {card.aliases.length > 0 ? (
              <div className="truncate pl-5" style={{ color: token.colorTextTertiary }}>
                别名：{card.aliases.join("、")}
              </div>
            ) : null}
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
            {shownTags.length > 0 ? (
              <span className="mr-0.5 inline-flex items-center gap-1">
                <TagOutlined style={{ color: token.colorTextTertiary }} aria-hidden="true" />
                {shownTags.map((tag) => (
                  <Tag key={tag} style={{ marginInlineEnd: 0 }}>
                    {tag}
                  </Tag>
                ))}
                {hiddenTagCount > 0 ? (
                  <span className="tabular-nums" style={{ color: token.colorTextTertiary }}>
                    +{hiddenTagCount}
                  </span>
                ) : null}
              </span>
            ) : null}
            {showCrossDocBadge && (card.evidence_doc_count ?? 0) > 1 ? (
              <Tag style={{ marginInlineEnd: 0 }}>跨 {card.evidence_doc_count} 篇</Tag>
            ) : null}
            {card.pii_tagged ? (
              <Tooltip title="来源文档含敏感信息（系统只读标记）">
                <Tag
                  color="warning"
                  style={{ marginInlineEnd: 0 }}
                  data-testid="concept-card-pii-tag"
                >
                  PII
                </Tag>
              </Tooltip>
            ) : null}
            {card.has_drifted_source ? (
              <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                来源有改动
              </Tag>
            ) : null}
            <ConceptStatusBadge
              certification={card.certification}
              formatStatus={card.format_status}
              testId="concept-card-status"
            />
          </div>
        </div>

        {/* Body: format error / pending excerpt / certified summary + key points */}
        {isInvalid && card.format_error ? (
          <Alert
            type="error"
            showIcon
            title={
              <span className="break-words">
                {card.format_error.file}
                {card.format_error.line ? ` L${card.format_error.line}` : ""}
                {card.format_error.field ? `（字段：${card.format_error.field}）` : ""}：
                {card.format_error.message}
              </span>
            }
          />
        ) : isPending ? (
          <p className="m-0 line-clamp-2" style={{ color: token.colorTextSecondary }}>
            {card.first_evidence_path ? `出自 ${card.first_evidence_path} 摘录：` : "来源摘录："}
            {card.first_evidence_excerpt
              ? `「${card.first_evidence_excerpt}」`
              : "待补齐简介与要点"}
          </p>
        ) : (
          <div className="space-y-1.5">
            {card.summary ? (
              <p className="m-0" style={{ color: token.colorText }}>
                {card.summary}
              </p>
            ) : null}
            {card.key_points_preview.length > 0 ? (
              <ul className="m-0 list-none space-y-1 pl-0">
                {card.key_points_preview.slice(0, 3).map((point, idx) => (
                  <li
                    key={`${card.id}-preview-${idx}`}
                    className="flex items-start gap-2"
                    style={{ color: token.colorTextSecondary }}
                  >
                    <span
                      className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ background: token.colorPrimary }}
                    />
                    <span className="truncate">{point}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        )}

        {/* Bottom 4-column structured metrics strip (single merged layer: term + value) */}
        <div
          className="grid grid-cols-2 overflow-hidden rounded-[8px] sm:grid-cols-4"
          style={{
            border: `1px solid ${token.colorBorderSecondary}`,
            background: token.colorFillQuaternary,
          }}
          data-testid="concept-card-metrics"
        >
          {metrics.map((metric, idx) => (
            <div
              key={metric.label}
              className="flex items-center justify-between gap-2 px-3 py-2"
              style={metricCellBorders(idx)}
            >
              <span className="truncate" style={{ color: token.colorTextTertiary }}>
                {metric.label}
              </span>
              <span className="font-semibold tabular-nums" style={{ color: token.colorText }}>
                {metric.value}
              </span>
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}
