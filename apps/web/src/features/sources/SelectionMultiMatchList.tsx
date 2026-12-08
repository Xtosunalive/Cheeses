import { useAuthorDisplay } from "@/lib/author-display";
import { getConceptPaletteVars } from "@/lib/concept-palette";
import { Alert, Button, Typography, theme } from "antd";
import type { ExistingConceptOption, SelectionAnchor } from "./SelectionToolbar";

/**
 * 划词或无绑定双链命中 ≥ 2 个同名概念时的消歧候选列表（从 SelectionToolbar 拆出保持单组件 ≤ 400 行）。
 * v2.0 M18（R18 / 剧本 21 ②）：逐候选叠加归属作者消歧标签（`姓名（部门 · 角色）`，
 * 经组织通讯录客户端联表；`created_by_user_id` 缺失或人员查不到时退化既有展示，绝不伪造）。
 */
export function SelectionMultiMatchList(props: {
  readonly anchor: SelectionAnchor;
  readonly matchedConcepts: readonly ExistingConceptOption[];
  readonly isLinking: boolean;
  readonly linkError: string | null;
  readonly onClose: () => void;
  readonly onInspectExistingConcept: (conceptId: string, lineNo: number) => void;
  readonly onLinkExistingConcept: (params: {
    conceptId: string;
    addAsAlias: boolean;
    selectedText: string;
    lineNo: number;
    excerpt: string;
  }) => void;
}) {
  const { token } = theme.useToken();
  const { displayAuthor } = useAuthorDisplay();
  return (
    <div
      className="max-h-[232px] w-[404px] space-y-1.5 overflow-y-auto px-2.5 py-2"
      style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
      data-testid="selection-multi-candidate-list"
    >
      {props.linkError ? (
        <div data-testid="selection-link-error">
          <Alert type="error" showIcon title={props.linkError} />
        </div>
      ) : null}
      {props.matchedConcepts.map((candidate) => {
        const dotColor =
          candidate.colorIndex !== undefined
            ? getConceptPaletteVars(candidate.colorIndex).dot
            : token.colorTextTertiary;
        const authorText = displayAuthor(candidate.created_by_user_id);
        return (
          <div
            key={candidate.id}
            className="flex items-center justify-between gap-2 rounded-[6px] px-2 py-1.5"
            style={{
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
            data-testid="selection-multi-candidate-item"
            data-concept-id={candidate.id}
          >
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: dotColor }}
                  aria-hidden="true"
                />
                <span className="truncate font-medium" style={{ color: token.colorText }}>
                  {candidate.name}
                </span>
                {authorText ? (
                  <span
                    className="shrink-0 truncate"
                    style={{ color: token.colorTextTertiary }}
                    data-testid="selection-candidate-author"
                  >
                    {authorText}
                  </span>
                ) : null}
              </div>
              <Typography.Text
                type="secondary"
                ellipsis={{ tooltip: candidate.summary }}
                className="block pl-3.5"
              >
                {candidate.summary || "暂无简介"}
              </Typography.Text>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <Button
                size="small"
                type="text"
                onClick={() => {
                  window.getSelection()?.removeAllRanges();
                  props.onInspectExistingConcept(candidate.id, props.anchor.lineNo);
                  props.onClose();
                }}
                data-testid="selection-candidate-inspect-btn"
              >
                查看
              </Button>
              <Button
                size="small"
                type="primary"
                loading={props.isLinking}
                onClick={() => {
                  props.onLinkExistingConcept({
                    conceptId: candidate.id,
                    addAsAlias: false,
                    selectedText: props.anchor.text,
                    lineNo: props.anchor.lineNo,
                    excerpt: props.anchor.excerpt,
                  });
                }}
                data-testid="selection-candidate-link-btn"
              >
                关联此句
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
