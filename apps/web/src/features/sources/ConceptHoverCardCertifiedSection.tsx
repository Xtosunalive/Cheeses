import { FreshnessDot } from "@/features/glossary";
import type { ConceptDetailResponse } from "@cheeses/shared";
import { Button, Tag, theme } from "antd";
import { HoverEvidence } from "./HoverEvidence";
import type { ExistingConceptOption } from "./SelectionToolbar";

/**
 * 已确认概念浮卡展示区（v3.6.2 / M41 验收修订纯拆自 `ConceptHoverCard.tsx`，仅拆不改行为）：
 * 简介、核心要点（前 2 条）、自由属性（前 4 条）、1 跳关系 Tag 与「编辑」「图谱」「核对出处」动作区；
 * 卡头「打开概念详情」由主组件承担。
 */
export function ConceptHoverCardCertifiedSection({
  detail,
  targetLineNo,
  documentId,
  documentHash,
  line,
  concepts,
  onManageEvidence,
  onClose,
  onOpenCertifiedDrawer,
  onOpenInGraph,
}: {
  readonly detail: ConceptDetailResponse;
  readonly targetLineNo: number;
  readonly documentId: string;
  readonly documentHash?: string;
  readonly line: string;
  readonly concepts: ExistingConceptOption[];
  readonly onManageEvidence?: (id: string) => void;
  readonly onClose: () => void;
  readonly onOpenCertifiedDrawer: (conceptId: string, name: string, lineNo: number) => void;
  readonly onOpenInGraph: (conceptId: string) => void;
}) {
  const { token } = theme.useToken();

  return (
    <>
      {detail.freshness && detail.freshness !== "fresh" ? (
        <div className="flex items-center gap-1.5" data-testid="hover-card-freshness">
          <FreshnessDot freshness={detail.freshness} showLabel />
        </div>
      ) : null}
      <p className="m-0 line-clamp-3" style={{ color: token.colorTextSecondary }}>
        {detail.concept.summary}
      </p>
      {detail.concept.key_points.length > 0 ? (
        <ul className="m-0 list-disc space-y-1 pl-4" style={{ color: token.colorText }}>
          {detail.concept.key_points.slice(0, 2).map((point) => (
            <li key={point} className="line-clamp-2">
              {point}
            </li>
          ))}
        </ul>
      ) : null}
      {detail.concept.properties && Object.keys(detail.concept.properties).length > 0 ? (
        <div
          className="space-y-1 rounded-[6px] px-2 py-1.5"
          style={{ background: token.colorFillQuaternary }}
          data-testid="hover-card-properties"
        >
          {Object.entries(detail.concept.properties)
            .slice(0, 4)
            .map(([key, value]) => (
              <div key={key} className="flex items-start justify-between gap-2">
                <span
                  className="micro shrink-0 pt-[1px]"
                  style={{ color: token.colorTextTertiary }}
                >
                  {key}
                </span>
                <span
                  className="micro min-w-0 flex-1 truncate text-right"
                  title={String(value)}
                  style={{ color: token.colorTextSecondary }}
                >
                  {String(value)}
                </span>
              </div>
            ))}
        </div>
      ) : null}
      {detail.relations.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {detail.relations.slice(0, 4).map((rel) => (
            <Tag key={rel.id} style={{ marginInlineEnd: 0 }}>
              {rel.relation_display_name}：{rel.peer_name}
            </Tag>
          ))}
        </div>
      ) : null}
      <div
        className="flex flex-wrap items-center justify-between gap-1.5 pt-2"
        style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
      >
        <div className="flex items-center gap-1">
          <Button
            size="small"
            type="primary"
            onClick={() => {
              onClose();
              onOpenCertifiedDrawer(detail.concept.id, detail.concept.name, targetLineNo);
            }}
            data-testid="hover-card-edit-btn"
          >
            编辑
          </Button>
          <Button
            size="small"
            onClick={() => {
              onClose();
              onOpenInGraph(detail.concept.id);
            }}
            data-testid="hover-card-graph-btn"
          >
            图谱
          </Button>
        </div>
        <HoverEvidence
          key={JSON.stringify([documentId, detail.concept.id, targetLineNo])}
          detail={detail}
          documentId={documentId}
          lineNo={targetLineNo}
          line={line}
          documentHash={documentHash}
          concepts={concepts}
          onClose={onClose}
          onManage={onManageEvidence}
        />
      </div>
    </>
  );
}
