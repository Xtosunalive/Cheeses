import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { useOptionalAuth } from "@/lib/auth-context";
import { toast } from "@/lib/toast";
import { clearDirtySession, useDirtySessionRegistration } from "@/lib/unsaved-guard";
import type { ConceptTypeDef } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  App as AntApp,
  Button,
  Drawer,
  Empty,
  Popconfirm,
  Result,
  Spin,
  Tag,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import {
  type ConceptTypeDraft,
  ConceptTypeInlineForm,
  EMPTY_CONCEPT_TYPE_DRAFT,
} from "./ConceptTypeInlineForm";

export interface ConceptTypesDrawerProps {
  open: boolean;
  onClose: () => void;
}

/** 概念类型注册表抽屉（v3.0 M24 / VAL-13）：仅系统所有者可管理，推荐属性键名仅作预填提示。 */
export function ConceptTypesDrawer({ open, onClose }: ConceptTypesDrawerProps) {
  const { token } = theme.useToken();
  const { modal } = AntApp.useApp();
  const queryClient = useQueryClient();
  const auth = useOptionalAuth();
  const isAuthPending = Boolean(auth?.isLoading && !auth.status);
  const isOwner = auth === null ? true : auth.status?.account?.system_role === "owner";

  const [sessionNonce, setSessionNonce] = useState(0);
  const [creating, setCreating] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [formDirty, setFormDirty] = useState(false);

  const resetEditState = () => {
    setCreating(false);
    setEditingKey(null);
    setFormError(null);
    setFormDirty(false);
  };

  useEffect(() => {
    if (open) {
      setSessionNonce((n) => n + 1);
      setCreating(false);
      setEditingKey(null);
      setFormError(null);
      setFormDirty(false);
    }
  }, [open]);

  const activeForm = creating || editingKey !== null;
  useDirtySessionRegistration(
    "concept-types-drawer",
    open && activeForm && formDirty,
    "概念类型未保存的修改",
  );

  const typesQuery = useQuery({
    queryKey: ["ontology-concept-types"],
    queryFn: () => apiClient.listConceptTypes(),
    enabled: open && isOwner,
  });

  const onWriteError = (err: unknown, fallback: string) => {
    const message = err instanceof ApiClientError ? err.message : fallback;
    setFormError(message);
    toast.error(message);
  };

  const saveMutation = useMutation({
    mutationFn: ({ mode, draft }: { mode: "create" | "edit"; draft: ConceptTypeDraft }) => {
      const common = {
        label: draft.label,
        ...(draft.description ? { description: draft.description } : {}),
        suggested_property_keys: draft.suggestedKeys,
      };
      return mode === "create"
        ? apiClient.createConceptType({ key: draft.key, ...common })
        : apiClient.updateConceptType(draft.key, common);
    },
    onSuccess: async (_res, vars) => {
      resetEditState();
      toast.success(vars.mode === "create" ? "已注册概念类型" : "已更新概念类型");
      await queryClient.invalidateQueries();
    },
    onError: (err, vars) =>
      onWriteError(
        err,
        vars.mode === "create" ? "注册概念类型失败，请重试。" : "更新概念类型失败，请重试。",
      ),
  });

  const deleteMutation = useMutation({
    mutationFn: (key: string) => apiClient.deleteConceptType(key),
    onSuccess: async () => {
      setEditingKey(null);
      toast.success("已删除概念类型");
      await queryClient.invalidateQueries();
    },
    onError: (err) =>
      toast.error(err instanceof ApiClientError ? err.message : "删除概念类型失败，请重试。"),
  });

  const requestClose = () => {
    if (activeForm && formDirty && !saveMutation.isPending) {
      modal.confirm({
        title: "放弃未保存的修改？",
        content: "关闭后当前概念类型的改动将丢失。",
        okText: "放弃并关闭",
        okType: "danger",
        cancelText: "继续编辑",
        onOk: () => {
          clearDirtySession("concept-types-drawer");
          setFormDirty(false);
          onClose();
        },
      });
      return;
    }
    onClose();
  };

  const items: ConceptTypeDef[] = typesQuery.data?.items ?? [];
  const busy = saveMutation.isPending || deleteMutation.isPending;

  return (
    <Drawer
      open={open}
      onClose={requestClose}
      title="概念类型"
      size={640}
      destroyOnHidden
      extra={
        isOwner ? (
          <div className="flex items-center gap-1.5">
            <Tooltip title="刷新" trigger={["hover", "focus"]}>
              <Button
                type="text"
                size="small"
                aria-label="刷新"
                icon={<RefreshCw aria-hidden="true" />}
                loading={typesQuery.isFetching}
                onClick={() => void typesQuery.refetch()}
                data-testid="btn-refresh-concept-types"
              />
            </Tooltip>
            <Tooltip title="注册新类型" trigger={["hover", "focus"]}>
              <Button
                type="primary"
                size="small"
                aria-label="注册新类型"
                icon={<Plus />}
                disabled={busy}
                onClick={() => {
                  setEditingKey(null);
                  setFormError(null);
                  setCreating(true);
                }}
                data-testid="btn-add-concept-type"
              />
            </Tooltip>
          </div>
        ) : null
      }
    >
      <div key={sessionNonce} className="space-y-3" data-testid="concept-types-drawer">
        {isAuthPending ? null : !isOwner ? (
          <Result
            status="403"
            title="仅系统所有者可管理概念类型"
            subTitle="当前账号无权查看或修改概念类型注册表。"
            data-testid="concept-types-forbidden"
          />
        ) : typesQuery.isLoading ? (
          <div className="flex justify-center py-12">
            <Spin />
          </div>
        ) : typesQuery.isError ? (
          <QueryErrorState
            error={typesQuery.error}
            onRetry={() => void typesQuery.refetch()}
            compact
            testId="concept-types-error"
          />
        ) : (
          <>
            {creating ? (
              <ConceptTypeInlineForm
                key={`create-${sessionNonce}`}
                mode="create"
                initialDraft={EMPTY_CONCEPT_TYPE_DRAFT}
                saving={saveMutation.isPending}
                error={formError}
                onDirtyChange={setFormDirty}
                onSave={(draft) => saveMutation.mutate({ mode: "create", draft })}
                onCancel={resetEditState}
              />
            ) : null}
            {items.length === 0 ? (
              !creating ? (
                <Empty description="尚未注册概念类型" data-testid="concept-types-empty" />
              ) : null
            ) : (
              items.map((item) =>
                editingKey === item.key ? (
                  <ConceptTypeInlineForm
                    key={`edit-${item.key}-${sessionNonce}`}
                    mode="edit"
                    initialDraft={{
                      key: item.key,
                      label: item.label,
                      description: item.description ?? "",
                      suggestedKeys: item.suggested_property_keys,
                    }}
                    saving={saveMutation.isPending}
                    error={formError}
                    onDirtyChange={setFormDirty}
                    onSave={(draft) => saveMutation.mutate({ mode: "edit", draft })}
                    onCancel={resetEditState}
                  />
                ) : (
                  <div
                    key={item.key}
                    className="space-y-2 rounded-lg p-3"
                    style={{ border: `1px solid ${token.colorBorderSecondary}` }}
                    data-testid="concept-type-row"
                    data-type-key={item.key}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Typography.Text strong>{item.label}</Typography.Text>
                          <Typography.Text type="secondary" code>
                            {item.key}
                          </Typography.Text>
                        </div>
                        {item.description ? (
                          <Typography.Text type="secondary" className="block">
                            {item.description}
                          </Typography.Text>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <Tooltip title="编辑概念类型" trigger={["hover", "focus"]}>
                          <Button
                            type="text"
                            size="small"
                            aria-label={`编辑 ${item.label}`}
                            icon={<Pencil />}
                            disabled={busy}
                            onClick={() => {
                              setCreating(false);
                              setFormError(null);
                              setEditingKey(item.key);
                            }}
                            data-testid={`btn-edit-concept-type-${item.key}`}
                          />
                        </Tooltip>
                        <Popconfirm
                          title={`确认删除概念类型「${item.label}」？`}
                          description="删除后新建或编辑概念将无法再选择该类型，已有概念文件不会被改写。"
                          okText="确认删除"
                          cancelText="取消"
                          okButtonProps={{ danger: true }}
                          onConfirm={() => deleteMutation.mutate(item.key)}
                        >
                          <Tooltip title="删除概念类型" trigger={["hover", "focus"]}>
                            <Button
                              type="text"
                              size="small"
                              danger
                              aria-label={`删除 ${item.label}`}
                              icon={<Trash2 />}
                              disabled={busy}
                              data-testid={`btn-delete-concept-type-${item.key}`}
                            />
                          </Tooltip>
                        </Popconfirm>
                      </div>
                    </div>
                    {item.suggested_property_keys.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5" data-testid={`type-keys-${item.key}`}>
                        {item.suggested_property_keys.map((propKey) => (
                          <Tag key={propKey} style={{ marginInlineEnd: 0 }}>
                            {propKey}
                          </Tag>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ),
              )
            )}
          </>
        )}
      </div>
    </Drawer>
  );
}
