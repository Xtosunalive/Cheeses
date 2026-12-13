import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { useDirtySessionRegistration } from "@/lib/unsaved-guard";
import type { Domain } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Input, Tooltip, Typography, theme } from "antd";
import { Save } from "lucide-react";
import { useState } from "react";

export interface DomainDescriptionInlineProps {
  domain: Domain;
  isOwner: boolean;
}

/**
 * 知识域说明原地内联编辑（v3.5 M32 / ADR-110）：仅 Owner 可编辑，走既有
 * `PATCH /api/domains/:id`（部分更新，只提交 description）；非 Owner 只读。
 * 沿用既有内联表单惯例——尾部「取消」文字按钮 + 纯图标「保存」，有未保存改动时注册脏会话
 * （切作用域 / 切页 / 切库 / 登出统一由离开守卫确认）；空描述时 Owner 见「添加说明」，
 * 非 Owner 不渲染占位。保存成功 / 失败走全站统一 Toast（ADR-037）；失败回滚为编辑前的值（失败零副作用）。
 */
export function DomainDescriptionInline({ domain, isOwner }: DomainDescriptionInlineProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const current = domain.description?.trim() ?? "";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const dirty = editing && draft.trim() !== current;
  useDirtySessionRegistration(
    `glossary-domain-description:${domain.id}`,
    dirty,
    `知识域「${domain.name}」的说明`,
  );

  const saveMutation = useMutation({
    mutationFn: (next: string) => apiClient.updateDomain(domain.id, { description: next }),
    onSuccess: (res) => {
      setEditing(false);
      queryClient.setQueryData(queryKeys.domains, (old: { domains: Domain[] } | undefined) =>
        old
          ? {
              ...old,
              domains: old.domains.map((item) => (item.id === res.domain.id ? res.domain : item)),
            }
          : old,
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.domains });
      toast.success("已保存知识域说明");
    },
    onError: () => {
      setEditing(false);
      toast.error("知识域说明保存失败，已恢复原内容");
    },
  });

  if (editing) {
    const cancel = () => {
      if (!saveMutation.isPending) setEditing(false);
    };
    const save = () => {
      if (saveMutation.isPending) return;
      if (dirty) saveMutation.mutate(draft.trim());
      else setEditing(false);
    };
    return (
      <div className="flex min-w-0 flex-1 items-center gap-1" data-testid="domain-description-edit">
        <Input
          size="small"
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onPressEnter={save}
          onKeyDown={(e) => {
            if (e.key === "Escape") cancel();
          }}
          aria-label="知识域说明"
          data-testid="domain-description-input"
        />
        <Button
          type="text"
          size="small"
          onClick={cancel}
          disabled={saveMutation.isPending}
          data-testid="btn-cancel-domain-description"
        >
          取消
        </Button>
        <Tooltip title="保存" trigger={["hover", "focus"]}>
          <Button
            type="text"
            size="small"
            icon={<Save />}
            aria-label="保存知识域说明"
            onClick={save}
            loading={saveMutation.isPending}
            data-testid="btn-save-domain-description"
          />
        </Tooltip>
      </div>
    );
  }

  if (!current) {
    return isOwner ? (
      <Button
        type="text"
        size="small"
        className="px-1.5!"
        style={{ color: token.colorTextSecondary }}
        onClick={() => {
          setDraft("");
          setEditing(true);
        }}
        data-testid="btn-add-domain-description"
      >
        添加说明
      </Button>
    ) : null;
  }

  return (
    <Typography.Text
      type="secondary"
      className="min-w-0"
      ellipsis={{ tooltip: current }}
      onClick={
        isOwner
          ? () => {
              setDraft(current);
              setEditing(true);
            }
          : undefined
      }
      data-testid="domain-description-text"
    >
      {current}
    </Typography.Text>
  );
}
