import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { SinglePageView } from "@/components/shell/SinglePageView";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { clearDirtySession, useDirtySessionRegistration } from "@/lib/unsaved-guard";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App as AntApp, Button, Form } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { EvidenceSection, FormatErrorBanner, RelationsSection } from "./CertifiedDetailSections";
import {
  ConceptDetailEditForm,
  type ConceptEditFormValues,
  buildInitialFormValues,
  conceptEditFormValuesToRows,
  serializeFormValues,
} from "./ConceptDetailEditForm";
import { ConceptDetailHeaderBar } from "./ConceptDetailHeaderBar";
import {
  DetailSectionLabel,
  KeyPointsBox,
  PropertyList,
  SummaryBox,
} from "./ConceptDetailReadSections";
import { ConceptDetailSidePanel } from "./ConceptDetailSidePanel";
import { ConceptDetailErrorCard, ConceptDetailLoading } from "./ConceptDetailStates";
import { ConflictDialog } from "./ConflictDialog";
import { CreateRelationDialog } from "./CreateRelationDialog";
import { PendingRelationsSection } from "./PendingRelationsSection";
import { WakeupPanel } from "./WakeupPanel";
import { WikiDraftSection } from "./WikiDraftSection";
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
  const [relationDialogOpen, setRelationDialogOpen] = useState(false);
  const dirty = formDirty || removedEvidenceKeys.length > 0;

  const editInitRef = useRef<ConceptEditFormValues | null>(null);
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
    onSuccess: async () => {
      setFormError(null);
      toast.success("已保存");
      await queryClient.invalidateQueries();
      exitEditMode();
    },
    onError: (err) => {
      if (err instanceof ApiClientError && err.status === 409) {
        setConflictOpen(true);
        return;
      }
      setFormError(err instanceof ApiClientError ? err.message : "保存失败，请重试。");
    },
  });

  const deleteRelationMutation = useMutation({
    mutationFn: apiClient.deleteRelation,
    onSuccess: async () => {
      // AC-R7-07：破坏性操作就近反馈（契约 07 §三.3）
      toast.success("已删除该关联关系");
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
    saveMutation.mutate({
      ...validated.data,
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
      const next = buildInitialFormValues(refetched.data.concept);
      editInitRef.current = next;
      snapshotRef.current = serializeFormValues(next);
      form.setFieldsValue(next);
      setFormDirty(false);
      setRemovedEvidenceKeys([]);
    }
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
    <div
      className="flex flex-col gap-7"
      data-testid="certified-concept-detail"
      data-mode={editMode ? "edit" : "read"}
    >
      {mode === "page" ? <SemanticPageTitle title={data.concept.name} /> : null}
      {isInvalid && data.format_error ? (
        <FormatErrorBanner formatError={data.format_error} />
      ) : null}

      <ConceptDetailHeaderBar
        variant={mode}
        editMode={editMode}
        conceptName={data.concept.name}
        certification={data.concept.certification}
        formatStatus={data.concept.format_status}
        piiTagged={data.pii_tagged}
        editDisabled={isInvalid}
        saveDisabled={!dirty || isInvalid}
        saveLoading={saveMutation.isPending}
        cancelDisabled={saveMutation.isPending}
        onBackToOrigin={handleBackToOrigin}
        onEnterEdit={enterEditMode}
        onSave={handleSave}
        onCancelEdit={handleCancelEdit}
      />

      {formError ? (
        <div data-testid="certified-form-error">
          <Alert type="error" showIcon title={formError} />
        </div>
      ) : null}

      {editMode ? (
        <ConceptDetailEditForm
          form={form}
          conceptId={data.concept.id}
          knownPropertyKeys={knownKeysQuery.data?.known_property_keys ?? []}
          onValuesChange={syncDirty}
        />
      ) : (
        <>
          <SummaryBox summary={data.concept.summary} />
          <KeyPointsBox keyPoints={data.concept.key_points} />
          {mode === "drawer" ? (
            <section className="space-y-2">
              <DetailSectionLabel label="自由属性" />
              <PropertyList properties={data.concept.properties} emptyText="暂无自由属性" />
            </section>
          ) : null}
        </>
      )}

      <RelationsSection
        relations={data.relations}
        disabled={isInvalid}
        deletePending={deleteRelationMutation.isPending}
        onOpenConcept={onOpenConcept}
        onDeleteRelation={(relationId) => deleteRelationMutation.mutate(relationId)}
        onOpenCreateRelation={() => setRelationDialogOpen(true)}
      />

      {/* M9：AI 待确认候选关系审核区（无候选时不渲染；页面与抽屉两种形态都挂载） */}
      <PendingRelationsSection
        pendingRelations={data.pending_relations ?? []}
        onOpenPending={onOpenPendingConcept}
        onOpenConcept={onOpenConcept}
      />

      {mode === "page" ? (
        <>
          <EvidenceSection
            evidence={
              editMode && removedEvidenceKeys.length > 0
                ? data.evidence.filter((ev) => !removedEvidenceKeys.includes(evidenceKey(ev)))
                : data.evidence
            }
            evidenceByDocument={
              editMode && removedEvidenceKeys.length > 0 ? undefined : data.evidence_by_document
            }
            allSourcesRemoved={data.all_sources_removed}
            onOpenDocument={(docId, lineNo) =>
              onOpenDocument(docId, lineNo, { id: data.concept.id, name: data.concept.name })
            }
            onRemoveEvidence={
              editMode
                ? (ev) => setRemovedEvidenceKeys((prev) => [...prev, evidenceKey(ev)])
                : undefined
            }
            removeDisabled={saveMutation.isPending}
            emptyText={
              editMode && removedEvidenceKeys.length > 0
                ? "已移除全部来源证据（保存后将保留为独立概念）"
                : undefined
            }
            titleExtra={
              editMode && removedEvidenceKeys.length > 0 ? (
                <Button
                  type="link"
                  size="small"
                  className="h-auto! px-0! py-0!"
                  onClick={() => setRemovedEvidenceKeys([])}
                  data-testid="btn-restore-edit-evidence"
                >
                  恢复已移除（{removedEvidenceKeys.length}）
                </Button>
              ) : undefined
            }
            extraContent={
              <WakeupPanel
                conceptId={data.concept.id}
                detail={data}
                onConflict={() => setConflictOpen(true)}
                onOpenDocument={(docId, lineNo) =>
                  onOpenDocument(docId, lineNo, { id: data.concept.id, name: data.concept.name })
                }
              />
            }
          />
          <WikiDraftSection
            conceptId={data.concept.id}
            conceptName={data.concept.name}
            fileSha256={data.file_sha256}
            freeBodyMarkdown={data.free_body_markdown}
            isCertified={true}
            initialDraft={data.wiki_draft}
            onConflict={() => setConflictOpen(true)}
            showFreeBody={true}
            evidenceCount={data.evidence.length}
          />
        </>
      ) : (
        <WikiDraftSection
          conceptId={data.concept.id}
          conceptName={data.concept.name}
          fileSha256={data.file_sha256}
          freeBodyMarkdown={data.free_body_markdown}
          isCertified={true}
          initialDraft={data.wiki_draft}
          onConflict={() => setConflictOpen(true)}
        />
      )}
    </div>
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
              onAddProperty={enterEditMode}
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
        onCancel={() => setConflictOpen(false)}
        isReloading={detailQuery.isFetching}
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
