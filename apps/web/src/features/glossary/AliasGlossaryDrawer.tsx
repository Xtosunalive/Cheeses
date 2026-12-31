import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { useOptionalAuth } from "@/lib/auth-context";
import { toast } from "@/lib/toast";
import { clearDirtySession, useDirtySessionRegistration } from "@/lib/unsaved-guard";
import { type AliasGlossaryEntry, normalizeTerm } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  App as AntApp,
  Button,
  Drawer,
  Empty,
  Popconfirm,
  Spin,
  Table,
  Tooltip,
  Typography,
  theme,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import {
  type AliasGlossaryDraft,
  AliasGlossaryInlineForm,
  EMPTY_ALIAS_GLOSSARY_DRAFT,
} from "./AliasGlossaryInlineForm";

export interface AliasGlossaryDrawerProps {
  open: boolean;
  onClose: () => void;
  existingConceptNames?: readonly string[];
}

/**
 * 全局别名词典抽屉（v3.1 M25 / ADR-104 / VAL-17，与概念类型管理抽屉并列）：
 * 只读查看对全部已认证身份开放（规范词 ↔ 别名/缩写/曾用名映射，表列「规范词 / 别名 / 说明」），
 * 仅系统所有者可增删改（非 Owner 隐藏维护控件纯只读）。诚实四态齐全；打开才发请求、
 * 关闭零 DOM 零请求；写失败（含 422）就地展示不弹外部 Toast；删除必经 Popconfirm 写清后果。
 */
export function AliasGlossaryDrawer({
  open,
  onClose,
  existingConceptNames,
}: AliasGlossaryDrawerProps) {
  const { token } = theme.useToken();
  const { modal } = AntApp.useApp();
  const queryClient = useQueryClient();
  const auth = useOptionalAuth();
  const isOwner = auth === null ? true : auth.status?.account?.system_role === "owner";

  const [sessionNonce, setSessionNonce] = useState(0);
  const [creating, setCreating] = useState(false);
  const [editingCanonical, setEditingCanonical] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [formDirty, setFormDirty] = useState(false);

  const resetEditState = () => {
    setCreating(false);
    setEditingCanonical(null);
    setFormError(null);
    setFormDirty(false);
  };

  useEffect(() => {
    if (open) {
      setSessionNonce((n) => n + 1);
      setCreating(false);
      setEditingCanonical(null);
      setFormError(null);
      setFormDirty(false);
    }
  }, [open]);

  const activeForm = creating || editingCanonical !== null;
  useDirtySessionRegistration(
    "alias-glossary-drawer",
    open && activeForm && formDirty,
    "别名词典未保存的修改",
  );

  const glossaryQuery = useQuery({
    queryKey: ["ontology-alias-glossary"],
    queryFn: () => apiClient.listAliasGlossary(),
    enabled: open,
  });

  const onWriteError = (err: unknown, fallback: string) => {
    const message = err instanceof ApiClientError ? err.message : fallback;
    setFormError(message);
  };

  const saveMutation = useMutation({
    mutationFn: ({ mode, draft }: { mode: "create" | "edit"; draft: AliasGlossaryDraft }) => {
      const common = {
        aliases: draft.aliases,
        ...(draft.description ? { description: draft.description } : {}),
      };
      return mode === "create"
        ? apiClient.createAliasGlossaryEntry({
            canonical: draft.canonical,
            aliases: draft.aliases,
            ...(draft.description ? { description: draft.description } : {}),
          })
        : apiClient.updateAliasGlossaryEntry(draft.canonical, common);
    },
    onSuccess: async (_res, vars) => {
      resetEditState();
      toast.success(vars.mode === "create" ? "已登记别名词典表项" : "已更新别名词典表项");
      await queryClient.invalidateQueries();
    },
    onError: (err, vars) =>
      onWriteError(
        err,
        vars.mode === "create"
          ? "登记别名词典表项失败，请重试。"
          : "更新别名词典表项失败，请重试。",
      ),
  });

  const deleteMutation = useMutation({
    mutationFn: (canonical: string) => apiClient.removeAliasGlossaryEntry(canonical),
    onSuccess: async () => {
      setEditingCanonical(null);
      toast.success("已删除别名词典表项");
      await queryClient.invalidateQueries();
    },
    onError: (err) =>
      toast.error(err instanceof ApiClientError ? err.message : "删除别名词典表项失败，请重试。"),
  });

  const requestClose = () => {
    if (activeForm && formDirty && !saveMutation.isPending) {
      modal.confirm({
        title: "放弃未保存的修改？",
        content: "关闭后当前别名词典表项的改动将丢失。",
        okText: "放弃并关闭",
        okType: "danger",
        cancelText: "继续编辑",
        onOk: () => {
          clearDirtySession("alias-glossary-drawer");
          setFormDirty(false);
          onClose();
        },
      });
      return;
    }
    onClose();
  };

  const items: AliasGlossaryEntry[] = glossaryQuery.data?.items ?? [];
  const existingConceptNameSet = new Set(
    (existingConceptNames ?? []).map(normalizeTerm).filter(Boolean),
  );
  const busy = saveMutation.isPending || deleteMutation.isPending;

  const columns: ColumnsType<AliasGlossaryEntry> = [
    {
      title: "规范词",
      dataIndex: "canonical",
      key: "canonical",
      render: (canonical: string) => (
        <div className="min-w-0">
          <Typography.Text strong ellipsis={{ tooltip: canonical }}>
            {canonical}
          </Typography.Text>
          {existingConceptNameSet.has(normalizeTerm(canonical)) ? (
            <Typography.Text
              type="secondary"
              className="micro block"
              data-testid={`alias-glossary-concept-overlap-${canonical}`}
            >
              已存在同名概念，建议在概念页维护
            </Typography.Text>
          ) : null}
        </div>
      ),
    },
    {
      title: "别名",
      dataIndex: "aliases",
      key: "aliases",
      render: (aliases: string[]) => (
        <div className="flex flex-wrap gap-1">
          {aliases.map((alias) => (
            <Typography.Text
              key={alias}
              className="rounded px-1.5 py-px"
              style={{
                background: token.colorFillQuaternary,
                color: token.colorTextSecondary,
              }}
            >
              {alias}
            </Typography.Text>
          ))}
        </div>
      ),
    },
    {
      title: "说明",
      dataIndex: "description",
      key: "description",
      render: (description: string | undefined) =>
        description ? (
          <Typography.Text type="secondary" ellipsis={{ tooltip: description }}>
            {description}
          </Typography.Text>
        ) : (
          <Typography.Text type="secondary">—</Typography.Text>
        ),
    },
    ...(isOwner
      ? [
          {
            title: "操作",
            key: "actions",
            align: "center" as const,
            width: 96,
            render: (_val: unknown, record: AliasGlossaryEntry) => (
              <div className="flex items-center justify-center gap-1">
                <Tooltip title={`编辑 ${record.canonical}`} trigger={["hover", "focus"]}>
                  <Button
                    type="text"
                    size="small"
                    aria-label={`编辑 ${record.canonical}`}
                    icon={<Pencil />}
                    disabled={busy}
                    onClick={() => {
                      setCreating(false);
                      setFormError(null);
                      setEditingCanonical(record.canonical);
                    }}
                    data-testid={`btn-edit-alias-glossary-${record.canonical}`}
                  />
                </Tooltip>
                <Popconfirm
                  title={`确认删除「${record.canonical}」的词典表项？`}
                  description="删除后该规范词的别名兜底召回立即失效，已写入概念的别名不会被改写。"
                  okText="确认删除"
                  cancelText="取消"
                  okButtonProps={{ danger: true }}
                  onConfirm={() => deleteMutation.mutate(record.canonical)}
                >
                  <Tooltip title={`删除 ${record.canonical}`} trigger={["hover", "focus"]}>
                    <Button
                      type="text"
                      size="small"
                      danger
                      aria-label={`删除 ${record.canonical}`}
                      icon={<Trash2 />}
                      disabled={busy}
                      data-testid={`btn-delete-alias-glossary-${record.canonical}`}
                    />
                  </Tooltip>
                </Popconfirm>
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <Drawer
      open={open}
      onClose={requestClose}
      title="别名词典"
      size={640}
      destroyOnHidden
      extra={
        <div className="flex items-center gap-1.5">
          <Tooltip title="刷新" trigger={["hover", "focus"]}>
            <Button
              type="text"
              size="small"
              aria-label="刷新"
              icon={<RefreshCw aria-hidden="true" />}
              loading={glossaryQuery.isFetching}
              onClick={() => void glossaryQuery.refetch()}
              data-testid="btn-refresh-alias-glossary"
            />
          </Tooltip>
          {isOwner ? (
            <Tooltip title="登记表项" trigger={["hover", "focus"]}>
              <Button
                type="primary"
                size="small"
                aria-label="登记别名词典表项"
                icon={<Plus />}
                disabled={busy}
                onClick={() => {
                  setEditingCanonical(null);
                  setFormError(null);
                  setCreating(true);
                }}
                data-testid="btn-add-alias-glossary"
              />
            </Tooltip>
          ) : null}
        </div>
      }
    >
      <div key={sessionNonce} className="space-y-3" data-testid="alias-glossary-drawer">
        <Typography.Text type="secondary" className="micro block">
          仅维护不绑定概念的全局同义映射；已建概念请在概念页「术语」维护别名。
        </Typography.Text>
        {glossaryQuery.isLoading ? (
          <div className="flex justify-center py-12">
            <Spin />
          </div>
        ) : glossaryQuery.isError ? (
          <QueryErrorState
            error={glossaryQuery.error}
            onRetry={() => void glossaryQuery.refetch()}
            compact
            testId="alias-glossary-error"
          />
        ) : (
          <>
            {isOwner && creating ? (
              <AliasGlossaryInlineForm
                key={`create-${sessionNonce}`}
                mode="create"
                initialDraft={EMPTY_ALIAS_GLOSSARY_DRAFT}
                saving={saveMutation.isPending}
                error={formError}
                onDirtyChange={setFormDirty}
                onSave={(draft) => saveMutation.mutate({ mode: "create", draft })}
                onCancel={resetEditState}
              />
            ) : null}
            {isOwner && editingCanonical !== null ? (
              <AliasGlossaryInlineForm
                key={`edit-${editingCanonical}-${sessionNonce}`}
                mode="edit"
                initialDraft={{
                  canonical: editingCanonical,
                  aliases: items.find((item) => item.canonical === editingCanonical)?.aliases ?? [],
                  description:
                    items.find((item) => item.canonical === editingCanonical)?.description ?? "",
                }}
                saving={saveMutation.isPending}
                error={formError}
                onDirtyChange={setFormDirty}
                onSave={(draft) => saveMutation.mutate({ mode: "edit", draft })}
                onCancel={resetEditState}
              />
            ) : null}
            {items.length === 0 ? (
              !(isOwner && creating) ? (
                <Empty description="尚未登记别名词典" data-testid="alias-glossary-empty" />
              ) : null
            ) : (
              <div
                className="overflow-hidden rounded-lg"
                style={{ border: `1px solid ${token.colorBorderSecondary}` }}
              >
                <Table<AliasGlossaryEntry>
                  size="small"
                  rowKey={(record) => record.canonical}
                  columns={columns}
                  dataSource={items}
                  pagination={items.length > 20 ? { pageSize: 20, showSizeChanger: false } : false}
                  onRow={(record) =>
                    ({
                      "data-testid": "alias-glossary-row",
                      "data-canonical": record.canonical,
                    }) as React.HTMLAttributes<HTMLTableRowElement>
                  }
                />
              </div>
            )}
          </>
        )}
      </div>
    </Drawer>
  );
}
