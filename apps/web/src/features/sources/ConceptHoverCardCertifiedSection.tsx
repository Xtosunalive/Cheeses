import { FreshnessDot } from "@/features/glossary";
import type { ConceptDetailResponse } from "@cheeses/shared";
import { theme } from "antd";
import { HoverEvidence } from "./HoverEvidence";
import type { ExistingConceptOption } from "./SelectionToolbar";

/**
 * 已确认概念浮卡展示区（v3.13 W3 收敛精简）：
 * 仅展示鲜度提醒（非正常态）、简短定义、前 2 条核心要点、1 跳关系中性胶囊与当前行出处核对/移除。
 * 顶部圆形纯图标动作（编辑 / 详情 / 图谱 / 关闭）统一由主组件卡头承担。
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
}: {
  readonly detail: ConceptDetailResponse;
  readonly targetLineNo: number;
  readonly documentId: string;
  readonly documentHash?: string;
  readonly line: string;
  readonly concepts: ExistingConceptOption[];
  readonly onManageEvidence?: (id: string) => void;
  readonly onClose: () => void;
}) {
  const { token } = theme.useToken();
  const visibleKeyPoints = detail.concept.key_points
    .map((point) => point.trim())
    .filter(Boolean)
    .slice(0, 2);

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

      {visibleKeyPoints.length > 0 ? (
        <ul
          className="m-0 list-disc space-y-1 pl-4"
          style={{ color: token.colorText }}
          data-testid="hover-card-key-points"
        >
          {visibleKeyPoints.map((point, index) => (
            <li key={`${index}-${point}`} className="line-clamp-2">
              {point}
            </li>
          ))}
        </ul>
      ) : null}

      {detail.relations.length > 0 ? (
        <div className="flex flex-wrap gap-1.5" data-testid="hover-card-relations">
          {detail.relations.slice(0, 4).map((rel) => (
            <span
              key={rel.id}
              className="micro rounded px-2 py-0.5"
              style={{
                background: token.colorFillQuaternary,
                border: `1px solid ${token.colorBorderSecondary}`,
                color: token.colorTextSecondary,
              }}
            >
              {rel.relation_display_name}：{rel.peer_name}
            </span>
          ))}
        </div>
      ) : null}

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
    </>
  );
}
