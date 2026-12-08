import { Alert, Button, Input, Tooltip, Typography, theme } from "antd";
import { Save } from "lucide-react";
import { useEffect, useState } from "react";
import { ChipListEditor } from "./ConceptFormFields";

export interface AliasGlossaryDraft {
  canonical: string;
  aliases: string[];
  description: string;
}

export const EMPTY_ALIAS_GLOSSARY_DRAFT: AliasGlossaryDraft = {
  canonical: "",
  aliases: [],
  description: "",
};

export interface AliasGlossaryInlineFormProps {
  mode: "create" | "edit";
  initialDraft: AliasGlossaryDraft;
  saving: boolean;
  error: string | null;
  onDirtyChange: (dirty: boolean) => void;
  onSave: (draft: AliasGlossaryDraft) => void;
  onCancel: () => void;
}

/**
 * 别名词典抽屉内联新增/编辑子表单（v3.1 M25 / VAL-17）：
 * 编辑态规范词不可变（服务端以规范词定位表项），仅别名与说明可改；
 * 校验失败（本地必填校验与服务端 422）一律就地展示，不弹外部 Toast。
 */
export function AliasGlossaryInlineForm({
  mode,
  initialDraft,
  saving,
  error,
  onDirtyChange,
  onSave,
  onCancel,
}: AliasGlossaryInlineFormProps) {
  const { token } = theme.useToken();
  const [canonical, setCanonical] = useState(initialDraft.canonical);
  const [aliases, setAliases] = useState<string[]>(initialDraft.aliases);
  const [description, setDescription] = useState(initialDraft.description);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    onDirtyChange(
      canonical !== initialDraft.canonical ||
        description !== initialDraft.description ||
        JSON.stringify(aliases) !== JSON.stringify(initialDraft.aliases),
    );
  }, [canonical, aliases, description, initialDraft, onDirtyChange]);

  const submit = () => {
    const trimmedCanonical = canonical.trim();
    const trimmedAliases = Array.from(new Set(aliases.map((s) => s.trim()).filter(Boolean)));
    if (mode === "create" && !trimmedCanonical) {
      setLocalError("规范词不能为空。");
      return;
    }
    if (trimmedAliases.length === 0) {
      setLocalError("至少填写一个别名。");
      return;
    }
    setLocalError(null);
    onSave({
      canonical: trimmedCanonical,
      aliases: trimmedAliases,
      description: description.trim(),
    });
  };

  return (
    <div
      className="space-y-3 rounded-lg p-3"
      style={{
        background: token.colorBgLayout,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid={mode === "create" ? "alias-glossary-create-form" : "alias-glossary-edit-form"}
    >
      {(localError ?? error) ? <Alert type="error" showIcon title={localError ?? error} /> : null}
      <div className="space-y-1">
        <Typography.Text type="secondary">
          规范词{mode === "create" ? <span style={{ color: token.colorError }}> *</span> : null}
        </Typography.Text>
        <Input
          value={canonical}
          disabled={mode === "edit" || saving}
          maxLength={120}
          onChange={(e) => setCanonical(e.target.value)}
          placeholder="例如：Apache Kafka"
          aria-label="规范词"
          data-testid="alias-glossary-input-canonical"
        />
      </div>

      <ChipListEditor
        label="别名（缩写 / 曾用名，至少一个）"
        items={aliases}
        onChange={setAliases}
        placeholder="输入别名后回车"
        addButtonLabel="添加别名"
        disabled={saving}
        testIdPrefix="alias-glossary-alias"
      />

      <div className="space-y-1">
        <Typography.Text type="secondary">说明</Typography.Text>
        <Input
          value={description}
          disabled={saving}
          maxLength={200}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="简短描述适用范围（选填）"
          aria-label="说明"
          data-testid="alias-glossary-input-description"
        />
      </div>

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
            data-testid="btn-save-alias-glossary"
          />
        </Tooltip>
      </div>
    </div>
  );
}
