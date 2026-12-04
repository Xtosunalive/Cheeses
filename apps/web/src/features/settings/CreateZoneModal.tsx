import { DOMAIN_COLOR_HEX } from "@/lib/antd-theme";
import { apiClient } from "@/lib/api-client";
import { DOMAIN_COLORS, type Domain, type DomainColor } from "@cheeses/shared";
import { useMutation } from "@tanstack/react-query";
import { Alert, Button, Input, Modal, Typography, theme } from "antd";
import { useEffect, useState } from "react";

/**
 * 新建知识域轻量单步弹窗（ADR-056）：仅采集名称 / 6 色 / 简介，
 * 创建成功后直达 `#/settings/zones/:id` 详情页继续配置标签、概念与文档目录。
 */

export interface CreateZoneModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (domain: Domain) => Promise<void> | void;
}

export function CreateZoneModal({ open, onClose, onCreated }: CreateZoneModalProps) {
  const { token } = theme.useToken();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [color, setColor] = useState<DomainColor>("sky");
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName("");
    setDescription("");
    setColor("sky");
    setFormError(null);
  }, [open]);

  const createMutation = useMutation({
    mutationFn: () =>
      apiClient.createDomain({
        name: name.trim(),
        description: description.trim(),
        color,
        ai_accessible: false,
        match_tags: [],
        linked_doc_ids: [],
        linked_dir_prefixes: [],
        linked_concept_ids: [],
      }),
    onSuccess: async (res) => {
      setFormError(null);
      await onCreated(res.domain);
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : "创建失败，请重试。");
    },
  });

  const handleSubmit = () => {
    if (!name.trim()) {
      setFormError("知识域名称不能为空");
      return;
    }
    setFormError(null);
    createMutation.mutate();
  };

  return (
    <Modal
      title="新建知识域"
      open={open}
      onCancel={onClose}
      width={460}
      destroyOnHidden
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button onClick={onClose}>取消</Button>
          <Button
            type="primary"
            loading={createMutation.isPending}
            onClick={handleSubmit}
            data-testid="btn-create-zone-submit"
          >
            创建并配置范围
          </Button>
        </div>
      }
      data-testid="create-zone-modal"
    >
      <div className="space-y-3 pt-1">
        <div className="space-y-1">
          <Typography.Text strong>
            名称 <span style={{ color: token.colorError }}>*</span>
          </Typography.Text>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onPressEnter={handleSubmit}
            placeholder="如：工程笔记"
            aria-label="知识域名称"
            data-testid="name-input"
          />
        </div>

        <div className="space-y-1">
          <Typography.Text strong>知识域色</Typography.Text>
          <div className="flex items-center gap-2 pt-1">
            {DOMAIN_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`知识域色：${c}`}
                aria-pressed={color === c}
                onClick={() => setColor(c)}
                className="h-6 w-6 cursor-pointer rounded-full border-0"
                style={{
                  background: DOMAIN_COLOR_HEX[c],
                  outline: color === c ? `2px solid ${token.colorPrimary}` : "none",
                  outlineOffset: 2,
                }}
                data-testid={`color-option-${c}`}
              />
            ))}
          </div>
        </div>

        <div className="space-y-1">
          <Typography.Text strong>简介</Typography.Text>
          <Input.TextArea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="一句话描述该知识空间的用途"
            rows={2}
            aria-label="知识域简介"
            data-testid="description-input"
          />
        </div>

        {formError ? (
          <Alert type="error" showIcon title={formError} data-testid="create-zone-error" />
        ) : null}
      </div>
    </Modal>
  );
}
