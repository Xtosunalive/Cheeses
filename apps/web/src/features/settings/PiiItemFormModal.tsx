import { apiClient } from "@/lib/api-client";
import type { PiiConfig, PiiMatchType, SecuritySettingsResponse } from "@cheeses/shared";
import { useMutation } from "@tanstack/react-query";
import { Alert, Button, Input, Modal, Select, Switch, Tooltip, Typography } from "antd";
import { Save } from "lucide-react";
import { useState } from "react";

/**
 * 「新建/编辑个人信息项」弹窗（ADR-051 / 契约 07 §1.2 卡 2）：
 * 名称 / 匹配类型（精确词 / 正则）/ 匹配内容 / 占位符 / 启用开关。
 * 非法正则等 422 由后端返回，错误就近呈现在弹窗内（`pii-item-form-error`）。
 */

export interface PiiItemFormModalProps {
  open: boolean;
  /** 编辑态传入既有项；null 为新建。 */
  editing: PiiConfig["custom_items"][number] | null;
  onClose: () => void;
  /** 保存成功后回传完整安全配置（由父组件写入缓存）。 */
  onSaved: (res: SecuritySettingsResponse) => void;
}

interface ItemFormState {
  name: string;
  matchType: PiiMatchType;
  pattern: string;
  placeholder: string;
}

const EMPTY_ITEM_FORM: ItemFormState = {
  name: "",
  matchType: "exact",
  pattern: "",
  placeholder: "",
};

export function PiiItemFormModal({ open, editing, onClose, onSaved }: PiiItemFormModalProps) {
  const [form, setForm] = useState<ItemFormState>(EMPTY_ITEM_FORM);
  const [enabled, setEnabled] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);

  // 打开即按编辑态重置（防串态：上次草稿 / 编辑 A 切 B 不残留）
  const [wasOpen, setWasOpen] = useState(false);
  if (open && !wasOpen) {
    setWasOpen(true);
    setForm(
      editing
        ? {
            name: editing.name,
            matchType: editing.match_type,
            pattern: editing.pattern,
            placeholder: editing.placeholder,
          }
        : EMPTY_ITEM_FORM,
    );
    setEnabled(editing ? editing.enabled : true);
    setFormError(null);
  } else if (!open && wasOpen) {
    setWasOpen(false);
  }

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        name: form.name.trim(),
        match_type: form.matchType,
        pattern: form.pattern.trim(),
        placeholder: form.placeholder.trim(),
        enabled,
      };
      return editing
        ? apiClient.updatePiiItem({ id: editing.id, ...payload })
        : apiClient.createPiiItem(payload);
    },
    onSuccess: (res) => {
      setFormError(null);
      onSaved(res);
    },
    onError: (err) => {
      // 非法正则等 422 就近呈现，绝不静默
      setFormError(err instanceof Error ? err.message : "保存失败，请重试。");
    },
  });

  return (
    <Modal
      title={editing ? "编辑个人信息项" : "新建个人信息项"}
      open={open}
      onCancel={() => {
        setFormError(null);
        onClose();
      }}
      destroyOnHidden
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button
            onClick={() => {
              setFormError(null);
              onClose();
            }}
          >
            取消
          </Button>
          <Tooltip title="保存" trigger={["hover", "focus"]}>
            <Button
              type="primary"
              aria-label="保存"
              icon={<Save />}
              loading={saveMutation.isPending}
              onClick={() => saveMutation.mutate()}
              data-testid="btn-save-pii-item"
            />
          </Tooltip>
        </div>
      }
    >
      <div className="space-y-3" data-testid="pii-item-form">
        <div className="space-y-1">
          <Typography.Text strong>名称</Typography.Text>
          <Input
            value={form.name}
            onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
            placeholder="如：真实姓名"
            aria-label="个人信息项名称"
            data-testid="pii-item-name-input"
          />
        </div>
        <div className="space-y-1">
          <Typography.Text strong>匹配类型</Typography.Text>
          <Select
            value={form.matchType}
            onChange={(value) => setForm((prev) => ({ ...prev, matchType: value }))}
            options={[
              { value: "exact", label: "精确词" },
              { value: "regex", label: "正则" },
            ]}
            style={{ width: "100%" }}
            aria-label="匹配类型"
            data-testid="pii-item-match-type-select"
          />
        </div>
        <div className="space-y-1">
          <Typography.Text strong>匹配内容</Typography.Text>
          <Input
            value={form.pattern}
            onChange={(event) => setForm((prev) => ({ ...prev, pattern: event.target.value }))}
            placeholder={
              form.matchType === "regex" ? "正则表达式（非法时无法保存）" : "精确命中的词"
            }
            aria-label="匹配内容"
            data-testid="pii-item-pattern-input"
          />
        </div>
        <div className="space-y-1">
          <Typography.Text strong>占位符</Typography.Text>
          <Input
            value={form.placeholder}
            onChange={(event) => setForm((prev) => ({ ...prev, placeholder: event.target.value }))}
            placeholder="如：REDACTED_NAME"
            aria-label="占位符"
            data-testid="pii-item-placeholder-input"
          />
        </div>
        <div className="flex items-center justify-between">
          <Typography.Text strong>启用</Typography.Text>
          <Switch
            checked={enabled}
            aria-label="启用该个人信息项"
            onChange={setEnabled}
            data-testid="pii-item-enabled-switch"
          />
        </div>
        {formError ? (
          <Alert type="error" showIcon title={formError} data-testid="pii-item-form-error" />
        ) : null}
      </div>
    </Modal>
  );
}
