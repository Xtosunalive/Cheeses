import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { useOptionalAuth } from "@/lib/auth-context";
import { toast } from "@/lib/toast";
import { clearDirtySession, useDirtySessionRegistration } from "@/lib/unsaved-guard";
import type { AliasGlossaryEntry } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App as AntApp, Button, Drawer, Empty, Segmented, Spin, Tooltip, Typography } from "antd";
import { Plus, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import {
  type AliasGlossaryDraft,
  AliasGlossaryInlineForm,
  AliasGlossaryTable,
  type ConceptAliasSummaryItem,
  ConceptAliasesReadOnlyTable,
  EMPTY_ALIAS_GLOSSARY_DRAFT,
} from "./AliasGlossaryInlineForm";

export interface AliasGlossaryDrawerProps {
  open: boolean;
  onClose: () => void;
  existingConceptNames?: readonly string[];
  conceptAliases?: readonly ConceptAliasSummaryItem[];
  conceptAliasesLoading?: boolean;
  conceptAliasesFetching?: boolean;
  conceptAliasesError?: unknown;
  onRefreshConcepts?: () => void;
  onOpenConcept?: (conceptId: string) => void;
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
  conceptAliases = [],
  conceptAliasesLoading = false,
  conceptAliasesFetching = false,
  conceptAliasesError = null,
  onRefreshConcepts,
  onOpenConcept,
}: AliasGlossaryDrawerProps) {
  const { modal } = AntApp.useApp();
  const queryClient = useQueryClient();
  const auth = useOptionalAuth();
  const isOwner = auth === null ? true : auth.status?.account?.system_role === "owner";

  const [sessionNonce, setSessionNonce] = useState(0);
  const [activeTab, setActiveTab] = useState<"glossary" | "concepts">("glossary");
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
      setActiveTab("glossary");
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

  const confirmDiscardIfDirty = (onProceed: () => void, content: string, okText: string) => {
    if (activeForm && formDirty && !saveMutation.isPending) {
      modal.confirm({
        title: "放弃未保存的修改？",
        content,
        okText,
        okType: "danger",
        cancelText: "继续编辑",
        onOk: () => {
          clearDirtySession("alias-glossary-drawer");
          resetEditState();
          onProceed();
        },
      });
      return;
    }
    resetEditState();
    onProceed();
  };

  const requestClose = () =>
    confirmDiscardIfDirty(onClose, "关闭后当前别名词典表项的改动将丢失。", "放弃并关闭");

  const requestSwitchTab = (nextTab: "glossary" | "concepts") => {
    if (nextTab === activeTab) return;
    confirmDiscardIfDirty(
      () => setActiveTab(nextTab),
      "切换页签后当前别名词典表项的改动将丢失。",
      "放弃并切换",
    );
  };

  const requestCreate = () => {
    if (creating && activeTab === "glossary") return;
    confirmDiscardIfDirty(
      () => {
        setActiveTab("glossary");
        setCreating(true);
      },
      "新建表项后当前未保存的改动将丢失。",
      "放弃并新建",
    );
  };

  const items: AliasGlossaryEntry[] = glossaryQuery.data?.items ?? [];
  const busy = saveMutation.isPending || deleteMutation.isPending;
  const glossaryTabLabel =
    glossaryQuery.isLoading || glossaryQuery.isError ? "全局词典" : `全局词典 ${items.length}`;
  const conceptsTabLabel =
    conceptAliasesLoading || conceptAliasesError ? "来自概念" : `来自概念 ${conceptAliases.length}`;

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
              loading={
                activeTab === "concepts"
                  ? conceptAliasesLoading || conceptAliasesFetching
                  : glossaryQuery.isFetching
              }
              onClick={() => {
                if (activeTab === "concepts") {
                  onRefreshConcepts?.();
                } else {
                  void glossaryQuery.refetch();
                }
              }}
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
                onClick={requestCreate}
                data-testid="btn-add-alias-glossary"
              />
            </Tooltip>
          ) : null}
        </div>
      }
    >
      <div key={sessionNonce} className="space-y-3" data-testid="alias-glossary-drawer">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Segmented
            size="small"
            value={activeTab}
            onChange={(val) => requestSwitchTab(val as "glossary" | "concepts")}
            options={[
              { label: glossaryTabLabel, value: "glossary" },
              { label: conceptsTabLabel, value: "concepts" },
            ]}
            data-testid="alias-glossary-tab-segmented"
          />
          <Typography.Text type="secondary" className="micro">
            {activeTab === "glossary"
              ? "仅维护不绑定概念的全局同义映射；已建概念请在概念页「术语」维护。"
              : "汇总已确认概念的别名（只读），点击概念名跳至概念页维护。"}
          </Typography.Text>
        </div>
        {activeTab === "concepts" ? (
          conceptAliasesLoading ? (
            <div
              className="flex justify-center py-12"
              data-testid="alias-glossary-concepts-loading"
            >
              <Spin />
            </div>
          ) : conceptAliasesError ? (
            <QueryErrorState
              error={conceptAliasesError}
              onRetry={onRefreshConcepts ?? (() => undefined)}
              compact
              testId="alias-glossary-concepts-error"
            />
          ) : (
            <ConceptAliasesReadOnlyTable items={conceptAliases} onOpenConcept={onOpenConcept} />
          )
        ) : glossaryQuery.isLoading ? (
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
              <AliasGlossaryTable
                items={items}
                existingConceptNames={existingConceptNames}
                isOwner={isOwner}
                busy={busy}
                onEdit={(canonical) => {
                  setCreating(false);
                  setFormError(null);
                  setEditingCanonical(canonical);
                }}
                onDelete={(canonical) => deleteMutation.mutate(canonical)}
              />
            )}
          </>
        )}
      </div>
    </Drawer>
  );
}
