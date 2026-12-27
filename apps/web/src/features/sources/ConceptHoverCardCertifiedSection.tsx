import type { ConceptDetailResponse } from "@cheeses/shared";
import { theme } from "antd";
import { HoverEvidence } from "./HoverEvidence";

/**
 * 已确认概念浮卡展示区（v3.13 W5 对齐 Cheeses-Mono 原型）：
 * 仅展示 2–3 行简介、圆润关系胶囊（概念名 + 关系类型）与异常出处兜底「核对出处」按钮。
 */
export function ConceptHoverCardCertifiedSection({
  detail,
  needsManageFallback,
  onManageEvidence,
  onClose,
}: {
  readonly detail: ConceptDetailResponse;
  readonly needsManageFallback: boolean;
  readonly onManageEvidence?: (id: string) => void;
  readonly onClose: () => void;
}) {
  const { token } = theme.useToken();

  return (
    <>
      <p className="m-0 line-clamp-3" style={{ color: token.colorTextSecondary }}>
        {detail.concept.summary}
      </p>

      {detail.relations.length > 0 ? (
        <div className="flex flex-wrap gap-1.5" data-testid="hover-card-relations">
          {detail.relations.slice(0, 4).map((rel) => (
            <span
              key={rel.id}
              className="micro inline-flex items-center gap-1.5 rounded-full px-2.5 py-1"
              style={{
                background: token.colorFillQuaternary,
              }}
            >
              <span style={{ color: token.colorText }}>{rel.peer_name}</span>
              <span className="micro" style={{ color: token.colorTextTertiary }}>
                {rel.relation_display_name}
              </span>
            </span>
          ))}
        </div>
      ) : null}

      <HoverEvidence
        conceptId={detail.concept.id}
        needsManageFallback={needsManageFallback}
        onClose={onClose}
        onManage={onManageEvidence}
      />
    </>
  );
}
