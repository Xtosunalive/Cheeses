import { Alert, Button, Checkbox, Select, theme } from "antd";
import type { ExistingConceptOption } from "./SelectionToolbar";
import type { SelectionAnchor } from "./SelectionToolbar";

export interface SelectionLinkPanelProps {
  anchor: SelectionAnchor;
  existingConcepts: ExistingConceptOption[];
  isLinking: boolean;
  linkError: string | null;
  effectiveConceptId: string;
  onSelectConcept: (conceptId: string) => void;
  addAsAlias: boolean;
  onAddAsAliasChange: (next: boolean) => void;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Inline compact sub-panel for linking a selection to an existing concept (zero source .md write). */
export function SelectionLinkPanel({
  anchor,
  existingConcepts,
  isLinking,
  linkError,
  effectiveConceptId,
  onSelectConcept,
  addAsAlias,
  onAddAsAliasChange,
  onCancel,
  onConfirm,
}: SelectionLinkPanelProps) {
  const { token } = theme.useToken();

  return (
    <div
      className="w-[340px] space-y-2.5 px-3 py-2.5"
      style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
      data-testid="selection-link-panel"
    >
      <div
        className="flex items-center justify-between gap-2"
        style={{ color: token.colorTextTertiary }}
      >
        <span className="truncate">
          将「
          <span className="font-medium" style={{ color: token.colorText }}>
            {anchor.text}
          </span>
          」关联到已有概念
        </span>
        <span className="shrink-0 font-mono">L{anchor.lineNo}</span>
      </div>

      {linkError ? <Alert type="error" showIcon title={linkError} /> : null}

      <Select<string>
        className="w-full"
        size="middle"
        showSearch
        optionFilterProp="searchText"
        placeholder="选择目标已确认概念"
        value={effectiveConceptId || undefined}
        onChange={(val) => onSelectConcept(val)}
        getPopupContainer={(trigger) => trigger.parentElement ?? document.body}
        options={existingConcepts.map((c) => ({
          value: c.id,
          label: c.name,
          summary: c.summary,
          searchText: `${c.name} ${c.summary} ${c.aliases.join(" ")}`,
        }))}
        optionRender={(option) => (
          <div className="min-w-0 py-0.5">
            <div className="truncate font-medium" style={{ color: token.colorText }}>
              {option.data.label}
            </div>
            {option.data.summary ? (
              <div className="truncate" style={{ color: token.colorTextTertiary }}>
                {option.data.summary}
              </div>
            ) : null}
          </div>
        )}
        data-testid="selection-link-concept-select"
      />

      <Checkbox
        checked={addAsAlias}
        onChange={(e) => onAddAsAliasChange(e.target.checked)}
        data-testid="selection-link-as-alias"
      >
        <span style={{ color: token.colorTextSecondary }}>
          {/* 划选文字已在面板标题引述，此处不再重复 */}
          同时记为别名
        </span>
      </Checkbox>

      <div className="flex items-center justify-end gap-1.5 pt-0.5">
        <Button size="small" onClick={onCancel} disabled={isLinking}>
          取消
        </Button>
        <Button
          type="primary"
          size="small"
          loading={isLinking}
          disabled={!effectiveConceptId}
          onClick={onConfirm}
          data-testid="btn-confirm-link-existing"
        >
          确认关联
        </Button>
      </div>
    </div>
  );
}
