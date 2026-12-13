import { SinglePageView } from "@/components/shell/SinglePageView";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { isProposalQueuedResponse } from "@/lib/api-client-m17";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { clearDirtySession, useDirtySessionRegistration } from "@/lib/unsaved-guard";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App as AntApp, Form } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { CertifiedDetailMainSections } from "./CertifiedDetailMainSections";
import {
  type ConceptEditFormValues,
  buildInitialFormValues,
  conceptEditFormValuesToRows,
  serializeFormValues,
} from "./ConceptDetailEditForm";
import { ConceptDetailSidePanel } from "./ConceptDetailSidePanel";
import { ConceptDetailErrorCard, ConceptDetailLoading } from "./ConceptDetailStates";
import {
  ConflictDialog,
  type ConflictProposalContext,
  extractConflictFields,
} from "./ConflictDialog";
import { CreateRelationDialog } from "./CreateRelationDialog";
import { validateAndBuildConceptInput } from "./conceptFormLogic";
import { evidenceKey } from "./evidence-line";

export interface CertifiedConceptDetailProps {
  conceptId: string;
  libraryName: string;
  mode?: "page" | "drawer";
  onOpenConcept: (conceptId: string) => void;
  /** 候选关系待确认端点跳转（M9）：跳待确认概念详情。 */
  onOpenPendingConcept: (pendingKey: string) => void;
  onOpenDocument: (
    documentId: string,
    lineNo?: number,
    fromConcept?: { id: string; name: string },
  ) => void;
  onOpenInGraph: (conceptId: string) => void;
  onOpenZone?: (zoneId: string) => void;
  onBackToOrigin: () => void;
  onTitleResolved?: (title: string) => void;
}

export function CertifiedConceptDetail({
  conceptId,
  libraryName,
  mode = "page",
  onOpenConcept,
  onOpenPendingConcept,
  onOpenDocument,
  onOpenInGraph,
  onOpenZone,
  onBackToOrigin,
  onTitleResolved,
}: CertifiedConceptDetailProps) {
  const queryClient = useQueryClient();
  const { modal } = AntApp.useApp();
  const [form] = Form.useForm<ConceptEditFormValues>();

  const detailQuery = useQuery({
    queryKey: queryKeys.conceptDetail(conceptId),
    queryFn: () => apiClient.getConceptDetail(conceptId),
  });

  // Read/edit separation (ADR-037): the read frames render straight from the query
  // truth; editable form state only exists inside an explicit edit session.
  const [editMode, setEditMode] = useState(false);
  const [formDirty, setFormDirty] = useState(false);
  const [removedEvidenceKeys, setRemovedEvidenceKeys] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [conflictContext, setConflictContext] = useState<ConflictProposalContext | null>(null);
  const [relationDialogOpen, setRelationDialogOpen] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const dirty = formDirty || removedEvidenceKeys.length > 0;

  const editInitRef = useRef<ConceptEditFormValues | null>(null);
  const editVersion = useRef("");
  const snapshotRef = useRef("");

  const data = detailQuery.data;
  const isInvalid = data?.concept.format_status === "invalid";

  const knownKeysQuery = useQuery({
    queryKey: queryKeys.concepts({ status: "all" }),
    queryFn: () => apiClient.listConcepts({ status: "all" }),
    enabled: editMode,
  });

  useEffect(() => {
    if (detailQuery.data) {
      onTitleResolved?.(detailQuery.data.concept.name);
    }
  }, [detailQuery.data, onTitleResolved]);

  // The Form mounts in the same commit that flips editMode on, so the initial
  // snapshot is applied here where the form instance is already connected.
  useEffect(() => {
    if (editMode && editInitRef.current) {
      form.setFieldsValue(editInitRef.current);
      setFormDirty(false);
    }
  }, [editMode, form]);

  const exitEditMode = useCallback(() => {
    setEditMode(false);
    setFormDirty(false);
    setRemovedEvidenceKeys([]);
    setFormError(null);
    snapshotRef.current = "";
    editInitRef.current = null;
    form.resetFields();
  }, [form]);

  const enterEditMode = useCallback(() => {
    if (!data) return;
    setFormError(null);
    setRemovedEvidenceKeys([]);
    editVersion.current = data.file_sha256;
    editInitRef.current = buildInitialFormValues(data.concept);
    snapshotRef.current = serializeFormValues(editInitRef.current);
    setEditMode(true);
  }, [data]);

  // Dirty = the live form values differ from the entry snapshot (value compare is
  // stricter and more portable than isFieldsTouched, which stays false under some
  // AntD v6 programmatic input paths). Touched-but-reverted values disable saving.
  const syncDirty = useCallback(() => {
    setFormDirty(serializeFormValues(form.getFieldsValue()) !== snapshotRef.current);
  }, [form]);

  // AC-R7-07：编辑态脏会话注册进全局守卫（卸载 / 复原自动注销），
  // 侧导航 / ⌘K / 面包屑 / 返回 / 抽屉关闭等全出口据此拦截确认。
  useDirtySessionRegistration(
    `concept-edit-${conceptId}`,
    editMode && dirty,
    `概念「${data?.concept.name ?? conceptId}」的未保存编辑内容`,
  );

  const saveMutation = useMutation({
    mutationFn: (payload: Parameters<typeof apiClient.updateConcept>[1]) =>
      apiClient.updateConcept(conceptId, payload),
    onSuccess: async (res) => {
      setFormError(null);
      if (isProposalQueuedResponse(res)) {
        toast.info("已提交变更申请，等待域维护者审批");
      } else {
        toast.success("已保存");
      }
      await queryClient.invalidateQueries();
      exitEditMode();
    },
    onError: (err, payload) => {
      if (
        err instanceof ApiClientError &&
        err.status === 409 &&
        err.code !== "ACTIVE_LIBRARY_CHANGED"
      ) {
        setConflictContext(
          err.code === "MERGE_CONFLICT" && data
            ? {
                conceptId: data.concept.id,
                conflictFields: extractConflictFields(err),
                baseFileSha256: data.file_sha256,
                baseSnapshot: {
                  name: data.concept.name,
                  summary: data.concept.summary,
                  key_points: data.concept.key_points,
                  aliases: data.concept.aliases,
                  tags: data.concept.tags,
                  properties: data.concept.properties,
                },
                patchPayload: payload as unknown as Record<string, unknown>,
              }
            : null,
        );
        setConflictOpen(true);
        return;
      }
      setFormError(err instanceof ApiClientError ? err.message : "保存失败，请重试。");
    },
  });

  const deleteRelationMutation = useMutation({
    mutationFn: apiClient.deleteRelation,
    onSuccess: async (res) => {
      if (isProposalQueuedResponse(res)) {
        toast.info("已提交删除关系申请，等待域维护者审批");
      } else {
        // AC-R7-07：破坏性操作就近反馈（契约 07 §三.3）
        toast.success("已删除该关联关系");
      }
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "删除关系失败，请重试。");
    },
  });

  const handleSave = () => {
    if (!data) return;
    const values = form.getFieldsValue();
    const validated = validateAndBuildConceptInput({
      name: values.name ?? "",
      summary: values.summary ?? "",
      keyPoints: values.keyPoints ?? [],
      aliases: values.aliases ?? [],
      tags: values.tags ?? [],
      propertyRows: conceptEditFormValuesToRows(values.propertyRows),
      // v3.0 M24（VAL-13）：概念详情页编辑保存透传可选 type（null = 清为未分类）
      type: values.type ?? null,
    });
    if (!validated.ok) {
      setFormError(validated.error);
      return;
    }
    setFormError(null);
    const removedSet = new Set(removedEvidenceKeys);
    const removeEvidence =
      removedSet.size > 0
        ? data.evidence
            .filter((ev) => removedSet.has(evidenceKey(ev)))
            .map(({ document_id, locator, excerpt }) => ({ document_id, locator, excerpt }))
        : [];
    if (
      removedSet.size &&
      (data.file_sha256 !== editVersion.current || removeEvidence.length !== removedSet.size)
    ) {
      setFormError("概念或所选出处已变化，请重新核对后再移除。");
      return;
    }
    const { name, summary, key_points, properties } = data.concept;
    if (removeEvidence.length) {
      // 输入框只显示文本，混合编辑时也不能将未改动的数字或布尔值写成字符串。
      for (const [key, original] of Object.entries(properties)) {
        if (validated.data.properties[key] === String(original).trim())
          validated.data.properties[key] = original;
      }
    }
    saveMutation.mutate({
      ...(removeEvidence.length && !formDirty ? { name, summary, key_points } : validated.data),
      ...(removeEvidence.length > 0 ? { remove_evidence: removeEvidence } : {}),
      expected_file_sha256: data.file_sha256,
    });
  };

  const confirmDiscardThen = (action: () => void) => {
    // 走 AntApp 上下文的 modal（跟随深浅主题），静态 Modal.confirm 在深色下会亮白闪烁
    modal.confirm({
      title: "放弃未保存的修改？",
      content: "当前概念存在尚未保存的改动，继续操作将丢失这些修改。",
      okText: "放弃修改",
      okType: "danger",
      cancelText: "继续编辑",
      onOk: () => {
        // 放行前先注销脏会话，避免后续守卫出口二次拦截
        clearDirtySession(`concept-edit-${conceptId}`);
        action();
      },
    });
  };

  const handleCancelEdit = () => {
    if (dirty) {
      confirmDiscardThen(exitEditMode);
      return;
    }
    exitEditMode();
  };

  const handleBackToOrigin = () => {
    if (editMode && dirty) {
      confirmDiscardThen(onBackToOrigin);
      return;
    }
    if (editMode) exitEditMode();
    onBackToOrigin();
  };

  const handleConflictReload = async () => {
    const refetched = await detailQuery.refetch();
    if (refetched.data && editMode) {
      editVersion.current = refetched.data.file_sha256;
      const next = buildInitialFormValues(refetched.data.concept);
      editInitRef.current = next;
      snapshotRef.current = serializeFormValues(next);
      form.setFieldsValue(next);
      setFormDirty(false);
      setRemovedEvidenceKeys([]);
    }
    setReloadNonce((n) => n + 1);
    setConflictOpen(false);
  };

  // 404/请求失败时重置标题，避免顶栏残留上一概念面包屑
  useEffect(() => {
    if (detailQuery.isError) onTitleResolved?.("");
  }, [detailQuery.isError, onTitleResolved]);

  if (detailQuery.isLoading) {
    return <ConceptDetailLoading />;
  }

  // AC-R7-07 诚实四态：按 ApiClientError.status 分流 404 与网络/服务错误，就近重试
  if (detailQuery.isError || !data) {
    return (
      <ConceptDetailErrorCard
        error={detailQuery.error}
        onRetry={() => void detailQuery.refetch()}
        onBackToOrigin={onBackToOrigin}
        backLabel={mode === "drawer" ? "关闭" : "返回上一页"}
      />
    );
  }

  const mainSections = (
    <CertifiedDetailMainSections
      mode={mode}
      data={data}
      isInvalid={Boolean(isInvalid)}
      editMode={editMode}
      dirty={dirty}
      savePending={saveMutation.isPending}
      deleteRelationPending={deleteRelationMutation.isPending}
      formError={formError}
      form={form}
      knownPropertyKeys={knownKeysQuery.data?.known_property_keys ?? []}
      removedEvidenceKeys={removedEvidenceKeys}
      reloadNonce={reloadNonce}
      onSyncDirty={syncDirty}
      onBackToOrigin={handleBackToOrigin}
      onEnterEdit={enterEditMode}
      onSave={handleSave}
      onCancelEdit={handleCancelEdit}
      onOpenConcept={onOpenConcept}
      onOpenPendingConcept={onOpenPendingConcept}
      onOpenDocument={onOpenDocument}
      onDeleteRelation={(relationId) => deleteRelationMutation.mutate(relationId)}
      onOpenCreateRelation={() => setRelationDialogOpen(true)}
      onRemoveEvidenceKey={(key) => setRemovedEvidenceKeys((prev) => [...prev, key])}
      onRestoreEvidence={() => setRemovedEvidenceKeys([])}
      onConflict={(ctx) => {
        setConflictContext(ctx ?? null);
        setConflictOpen(true);
      }}
      onOpenInGraph={onOpenInGraph}
    />
  );

  return (
    <>
      {mode === "drawer" ? (
        mainSections
      ) : (
        <SinglePageView
          sidePanel={
            <ConceptDetailSidePanel
              data={data}
              libraryName={libraryName}
              onOpenInGraph={onOpenInGraph}
              onOpenZone={onOpenZone}
            />
          }
        >
          {mainSections}
        </SinglePageView>
      )}

      <ConflictDialog
        open={conflictOpen}
        conceptName={data.concept.name}
        onReloadDisk={handleConflictReload}
        onCancel={() => {
          setConflictOpen(false);
          setConflictContext(null);
        }}
        isReloading={detailQuery.isFetching}
        conflictContext={conflictContext}
        onProposalCreated={() => {
          setConflictOpen(false);
          setConflictContext(null);
          if (editMode) exitEditMode();
        }}
      />

      <CreateRelationDialog
        open={relationDialogOpen}
        sourceConceptId={data.concept.id}
        sourceConceptName={data.concept.name}
        onClose={() => setRelationDialogOpen(false)}
      />
    </>
  );
}
