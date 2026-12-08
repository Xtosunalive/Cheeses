import { Alert, Button, Input, Tooltip, Typography, theme } from "antd";
import { Save } from "lucide-react";
import { useEffect, useState } from "react";
import { ChipListEditor } from "./ConceptFormFields";

export interface ConceptTypeDraft {
  key: string;
  label: string;
  description: string;
  suggestedKeys: string[];
}

export const EMPTY_CONCEPT_TYPE_DRAFT: ConceptTypeDraft = {
  key: "",
  label: "",
  description: "",
  suggestedKeys: [],
};

export interface ConceptTypeInlineFormProps {
  mode: "create" | "edit";
  initialDraft: ConceptTypeDraft;
  saving: boolean;
  error: string | null;
  onDirtyChange: (dirty: boolean) => void;
  onSave: (draft: ConceptTypeDraft) => void;
  onCancel: () => void;
}

/** 概念类型抽屉内联新增/编辑子表单（标识在编辑态不可变；推荐属性键名仅作预填提示）。 */
export function ConceptTypeInlineForm({
  mode,
  initialDraft,
  saving,
  error,
  onDirtyChange,
  onSave,
  onCancel,
}: ConceptTypeInlineFormProps) {
  const { token } = theme.useToken();
  const [key, setKey] = useState(initialDraft.key);
  const [label, setLabel] = useState(initialDraft.label);
  const [description, setDescription] = useState(initialDraft.description);
  const [suggestedKeys, setSuggestedKeys] = useState<string[]>(initialDraft.suggestedKeys);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    onDirtyChange(
      key !== initialDraft.key ||
        label !== initialDraft.label ||
        description !== initialDraft.description ||
        JSON.stringify(suggestedKeys) !== JSON.stringify(initialDraft.suggestedKeys),
    );
  }, [key, label, description, suggestedKeys, initialDraft, onDirtyChange]);

  const submit = () => {
    const trimmedKey = key.trim();
    const trimmedLabel = label.trim();
    if (mode === "create" && !trimmedKey) {
      setLocalError("标识不能为空。");
      return;
    }
    if (!trimmedLabel) {
      setLocalError("显示名不能为空。");
      return;
    }
    setLocalError(null);
    onSave({
      key: trimmedKey,
      label: trimmedLabel,
      description: description.trim(),
      suggestedKeys: Array.from(new Set(suggestedKeys.map((s) => s.trim()).filter(Boolean))),
    });
  };

  return (
    <div
      className="space-y-3 rounded-lg p-3"
      style={{
        background: token.colorBgLayout,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid={mode === "create" ? "concept-type-create-form" : `concept-type-edit-form-${key}`}
    >
      {(localError ?? error) ? <Alert type="error" showIcon title={localError ?? error} /> : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Typography.Text type="secondary">
            标识{mode === "create" ? <span style={{ color: token.colorError }}> *</span> : null}
          </Typography.Text>
          <Input
            value={key}
            disabled={mode === "edit" || saving}
            maxLength={32}
            onChange={(e) => setKey(e.target.value)}
            placeholder="例如：algorithm"
            aria-label="标识"
            data-testid="concept-type-input-key"
          />
        </div>
        <div className="space-y-1">
          <Typography.Text type="secondary">
            显示名<span style={{ color: token.colorError }}> *</span>
          </Typography.Text>
          <Input
            value={label}
            disabled={saving}
            maxLength={64}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="例如：算法"
            aria-label="显示名"
            data-testid="concept-type-input-label"
          />
        </div>
      </div>

      <div className="space-y-1">
        <Typography.Text type="secondary">说明</Typography.Text>
        <Input
          value={description}
          disabled={saving}
          maxLength={200}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="简短描述适用范围（选填）"
          aria-label="说明"
          data-testid="concept-type-input-description"
        />
      </div>

      <ChipListEditor
        label="推荐属性键名（预填提示，留空不拦）"
        items={suggestedKeys}
        onChange={setSuggestedKeys}
        placeholder="输入属性名后回车"
        addButtonLabel="添加推荐属性键名"
        disabled={saving}
        testIdPrefix="concept-type-suggested-key"
      />

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button size="small" onClick={onCancel} disabled={saving}>
          取消
        </Button>
        <Tooltip title="保存" trigger={["hover", "focus"]}>
          <Button
            type="primary"
            size="small"
            aria-label="保存"
            icon={<Save />}
            loading={saving}
            onClick={submit}
            data-testid="btn-save-concept-type"
          />
        </Tooltip>
      </div>
    </div>
  );
}
