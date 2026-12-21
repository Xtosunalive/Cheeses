import { Button, Tag, Tooltip, Typography, theme } from "antd";
import {
  type EvidenceMemberPreview,
  type EvidenceRelation,
  PREVIEW_CURRENT_DOCUMENT,
} from "./mock-related-evidence";

export type RelatedEvidenceContext = "passage" | "document";

/** A 处成员属于当前原段，B 处成员属于当前文档时为真（确认包 E9 本段或本文）。 */
export function isCurrentMember(
  member: EvidenceMemberPreview,
  context: RelatedEvidenceContext,
): boolean {
  return context === "passage"
    ? member.isCurrent
    : member.documentTitle === PREVIEW_CURRENT_DOCUMENT;
}

function relationLabel(relation: EvidenceRelation): string {
  switch (relation.kind) {
    case "corrected_by":
      return `被第 ${relation.ref} 条更正`;
    case "corrects":
      return `更正第 ${relation.ref} 条`;
    case "supplements":
      return `补充第 ${relation.ref} 条`;
    case "conflicts":
      return `与第 ${relation.ref} 条冲突`;
    case "retest":
      return "后续复验";
  }
}

function lineLabel(member: EvidenceMemberPreview): string {
  return member.endLine > member.startLine
    ? `第 ${member.startLine}–${member.endLine} 行`
    : `第 ${member.startLine} 行`;
}

function SourceAction({
  member,
  onOpenSource,
}: {
  member: EvidenceMemberPreview;
  onOpenSource: (member: EvidenceMemberPreview, lineNo?: number) => void;
}) {
  const { token } = theme.useToken();
  if (member.snippetDeleted) {
    return null;
  }
  if (member.historical) {
    return (
      <Button
        type="link"
        size="small"
        style={{ paddingInline: 0 }}
        onClick={() => onOpenSource(member)}
      >
        打开当前原文
      </Button>
    );
  }
  if (member.locationLost) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <Button
          type="link"
          size="small"
          style={{ paddingInline: 0 }}
          onClick={() => onOpenSource(member)}
        >
          回原文
        </Button>
        <span className="micro" style={{ color: token.colorTextSecondary }}>
          位置已失效
        </span>
      </span>
    );
  }
  return (
    <Button
      type="link"
      size="small"
      style={{ paddingInline: 0 }}
      onClick={() => onOpenSource(member, member.startLine)}
    >
      回原文 {lineLabel(member)}
    </Button>
  );
}

/**
 * 相关证据组成员行（确认包 E9、E10、E12）：观察顺序号、文档名、日期、原句至多 3 行，
 * 中性关系标签与行尾回原文。分析状态组（E6）不显示关系标签。
 */
export function RelatedEvidenceMemberRow({
  member,
  context,
  showRelations,
  muted,
  onOpenSource,
}: {
  member: EvidenceMemberPreview;
  context: RelatedEvidenceContext;
  showRelations: boolean;
  /** 已失效组文档名与原句置灰（确认包 E11）。 */
  muted: boolean;
  onOpenSource: (member: EvidenceMemberPreview, lineNo?: number) => void;
}) {
  const { token } = theme.useToken();
  const labels = [
    ...(isCurrentMember(member, context) ? [context === "passage" ? "本段" : "本文"] : []),
    ...(showRelations ? member.relations.map(relationLabel) : []),
  ];

  return (
    <li className="flex gap-2 py-2" data-testid={`evidence-member-${member.seq}`}>
      <span
        className="micro w-4 shrink-0 pt-0.5 text-right tabular-nums"
        style={{ color: token.colorTextSecondary }}
      >
        {member.seq}
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="micro flex min-w-0 items-center gap-2">
          <span
            className="min-w-0 truncate"
            style={{ color: muted ? token.colorTextSecondary : token.colorText }}
          >
            {member.documentTitle}
          </span>
          <span className="shrink-0 tabular-nums" style={{ color: token.colorTextSecondary }}>
            {member.date ?? "日期未知"}
          </span>
        </div>
        {member.snippetDeleted ? (
          <Typography.Text type="secondary" className="block">
            片段已删除
          </Typography.Text>
        ) : (
          <Typography.Paragraph
            className="m-0"
            ellipsis={{ rows: 3 }}
            style={{ color: muted ? token.colorTextSecondary : token.colorText }}
          >
            {member.quote}
          </Typography.Paragraph>
        )}
        {labels.length > 0 || member.historical ? (
          <div className="flex flex-wrap items-center gap-1">
            {labels.map((label) => (
              <Tag key={label} style={{ marginInlineEnd: 0 }}>
                {label}
              </Tag>
            ))}
            {member.historical ? (
              <Tooltip title="历史部分无法从原文重建" trigger={["hover", "focus"]}>
                <Tag tabIndex={0} style={{ marginInlineEnd: 0 }}>
                  历史版本
                </Tag>
              </Tooltip>
            ) : null}
          </div>
        ) : null}
        <SourceAction member={member} onOpenSource={onOpenSource} />
      </div>
    </li>
  );
}
