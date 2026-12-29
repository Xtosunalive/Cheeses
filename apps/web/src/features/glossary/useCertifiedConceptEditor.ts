import { ApiClientError, apiClient } from "@/lib/api-client";
import { isProposalQueuedResponse } from "@/lib/api-client-m17";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import {
  clearDirtySession,
  useDirtySessionRegistration,
  useUnsavedExitGuard,
} from "@/lib/unsaved-guard";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App as AntApp, Form } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ConceptEditFormValues,
  buildInitialFormValues,
  serializeFormValues,
} from "./ConceptDetailEditForm";
import type { ConflictProposalContext } from "./ConflictDialog";
import {
  buildCertifiedConceptUpdatePayload,
  buildConflictContextFromError,
} from "./certified-concept-payload";
import { useConceptListBasics } from "./useConceptListBasics";

export function useCertifiedConceptEditor(
  conceptId: string,
  onTitleResolved?: (title: string) => void,
) {
  const queryClient = useQueryClient();
  const { modal } = AntApp.useApp();
  const [form] = Form.useForm<ConceptEditFormValues>();

  const detailQuery = useQuery({
    queryKey: queryKeys.conceptDetail(conceptId),
    queryFn: () => apiClient.getConceptDetail(conceptId),
  });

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

  const { conceptListQuery: knownKeysQuery, duplicateNameCount } = useConceptListBasics(
    data?.concept.name,
    editMode,
  );

  useEffect(() => {
    if (detailQuery.data) onTitleResolved?.(detailQuery.data.concept.name);
  }, [detailQuery.data, onTitleResolved]);

  useEffect(() => {
    if (detailQuery.isError) onTitleResolved?.("");
  }, [detailQuery.isError, onTitleResolved]);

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

  const { confirmLeaveThrough } = useUnsavedExitGuard();

  const enterEditMode = useCallback(() => {
    if (!data) return;
    const doEnter = () => {
      setFormError(null);
      setRemovedEvidenceKeys([]);
      editVersion.current = data.file_sha256;
      editInitRef.current = buildInitialFormValues(data.concept);
      snapshotRef.current = serializeFormValues(editInitRef.current);
      setEditMode(true);
    };
    confirmLeaveThrough(doEnter);
  }, [confirmLeaveThrough, data]);

  const syncDirty = useCallback(() => {
    setFormDirty(serializeFormValues(form.getFieldsValue()) !== snapshotRef.current);
  }, [form]);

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
      toast[isProposalQueuedResponse(res) ? "info" : "success"](
        isProposalQueuedResponse(res) ? "已提交变更申请，等待域维护者审批" : "已保存",
      );
      await queryClient.invalidateQueries();
      exitEditMode();
    },
    onError: (err, payload) => {
      if (
        err instanceof ApiClientError &&
        err.status === 409 &&
        err.code !== "ACTIVE_LIBRARY_CHANGED"
      ) {
        setConflictContext(buildConflictContextFromError(err, data, payload));
        setConflictOpen(true);
        return;
      }
      setFormError(err instanceof ApiClientError ? err.message : "保存失败，请重试。");
    },
  });

  const deleteRelationMutation = useMutation({
    mutationFn: apiClient.deleteRelation,
    onSuccess: async (res) => {
      toast[isProposalQueuedResponse(res) ? "info" : "success"](
        isProposalQueuedResponse(res) ? "已提交删除关系申请，等待域维护者审批" : "已删除该关联关系",
      );
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "删除关系失败，请重试。");
    },
  });

  const handleSave = () => {
    if (!data) return;
    const built = buildCertifiedConceptUpdatePayload({
      data,
      values: form.getFieldsValue(),
      removedEvidenceKeys,
      editVersionSha: editVersion.current,
      formDirty,
    });
    if (!built.ok) {
      setFormError(built.error);
      return;
    }
    setFormError(null);
    saveMutation.mutate(built.payload);
  };

  const confirmDiscardThen = (action: () => void) => {
    modal.confirm({
      title: "放弃未保存的修改？",
      content: "当前概念存在尚未保存的改动，继续操作将丢失这些修改。",
      okText: "放弃修改",
      okType: "danger",
      cancelText: "继续编辑",
      onOk: () => {
        clearDirtySession(`concept-edit-${conceptId}`);
        action();
      },
    });
  };

  const handleCancelEdit = () => (dirty ? confirmDiscardThen(exitEditMode) : exitEditMode());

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

  return {
    detailQuery,
    data,
    duplicateNameCount,
    form,
    editMode,
    dirty,
    formError,
    removedEvidenceKeys,
    setRemovedEvidenceKeys,
    conflictOpen,
    setConflictOpen,
    conflictContext,
    setConflictContext,
    relationDialogOpen,
    setRelationDialogOpen,
    reloadNonce,
    knownKeysQuery,
    saveMutation,
    deleteRelationMutation,
    enterEditMode,
    exitEditMode,
    syncDirty,
    handleSave,
    handleCancelEdit,
    confirmDiscardThen,
    handleConflictReload,
  };
}
