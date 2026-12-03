import { SinglePageView } from "@/components/shell/SinglePageView";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { Concept } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App as AntApp, Button, Card, Form, Spin, theme } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  EvidenceSection,
  FormatErrorBanner,
  FreeBodySection,
  RelationsSection,
} from "./CertifiedDetailSections";
import {
  ConceptDetailEditForm,
  type ConceptEditFormValues,
  conceptEditFormValuesToRows,
} from "./ConceptDetailEditForm";
import { ConceptDetailHeaderBar } from "./ConceptDetailHeaderBar";
import { KeyPointsBox, PropertyTilesBox, SummaryBox } from "./ConceptDetailReadSections";
import { ConceptDetailSidePanel } from "./ConceptDetailSidePanel";
import { ConflictDialog } from "./ConflictDialog";
import { CreateRelationDialog } from "./CreateRelationDialog";
import { WakeupPanel } from "./WakeupPanel";
import { validateAndBuildConceptInput } from "./conceptFormLogic";

export interface CertifiedConceptDetailProps {
  conceptId: string;
  libraryName: string;
  mode?: "page" | "drawer";
  onOpenConcept: (conceptId: string) => void;
  onOpenDocument: (
    documentId: string,
    lineNo?: number,
    fromConcept?: { id: string; name: string },
  ) => void;
  onOpenInGraph: (conceptId: string) => void;
  onBackToOrigin: () => void;
  onTitleResolved?: (title: string) => void;
}

function buildInitialFormValues(concept: Concept): ConceptEditFormValues {
  return {
    name: concept.name,
    summary: concept.summary,
    keyPoints: concept.key_points.length > 0 ? concept.key_points : [""],
    aliases: concept.aliases,
    tags: concept.tags,
    propertyRows: Object.entries(concept.properties).map(([key, value]) => ({
      key,
      value: String(value),
    })),
  };
}

/**
 * Canonical serialization of form values for the dirty snapshot compare. Key order
 * and Form.List registration timing must not affect the result, so every field is
 * normalized explicitly instead of comparing raw `getFieldsValue()` JSON.
 */
function serializeFormValues(values: Partial<ConceptEditFormValues> | undefined): string {
  const v = values ?? {};
  return JSON.stringify({
    name: v.name ?? "",
    summary: v.summary ?? "",
    keyPoints: (v.keyPoints ?? []).map((point) => point ?? ""),
    aliases: (v.aliases ?? []).filter((alias) => Boolean(alias)),
    tags: (v.tags ?? []).filter((tag) => Boolean(tag)),
    propertyRows: (v.propertyRows ?? []).map((row) => ({
      key: row?.key ?? "",
      value: row?.value ?? "",
    })),
  });
}

export function CertifiedConceptDetail({
  conceptId,
  libraryName,
  mode = "page",
  onOpenConcept,
  onOpenDocument,
  onOpenInGraph,
  onBackToOrigin,
  onTitleResolved,
}: CertifiedConceptDetailProps) {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();
  const { modal } = AntApp.useApp();
  const [form] = Form.useForm<ConceptEditFormValues>();

  const detailQuery = useQuery({
    queryKey: queryKeys.conceptDetail(conceptId),
    queryFn: () => apiClient.getConceptDetail(conceptId),
  });

  // Read/edit separation (ADR-037): the read frames render straight from the query
  // truth; editable form state only exists inside an explicit edit session.
  const [editMode, setEditMode] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [relationDialogOpen, setRelationDialogOpen] = useState(false);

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
      setDirty(false);
    }
  }, [editMode, form]);

  const exitEditMode = useCallback(() => {
    setEditMode(false);
    setDirty(false);
    setFormError(null);
    snapshotRef.current = "";
    editInitRef.current = null;
    form.resetFields();
  }, [form]);

  const enterEditMode = useCallback(() => {
    if (!data) return;
    setFormError(null);
    editInitRef.current = buildInitialFormValues(data.concept);
    snapshotRef.current = serializeFormValues(editInitRef.current);
    setEditMode(true);
  }, [data]);

  // Dirty = the live form values differ from the entry snapshot (value compare is
  // stricter and more portable than isFieldsTouched, which stays false under some
  // AntD v6 programmatic input paths). Touched-but-reverted values disable saving.
  const syncDirty = useCallback(() => {
    setDirty(serializeFormValues(form.getFieldsValue()) !== snapshotRef.current);
  }, [form]);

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
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      setFormError(err instanceof ApiClientError ? err.message : "删除关系失败，请重试。");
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
    saveMutation.mutate({
      ...validated.data,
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
      onOk: action,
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
      setDirty(false);
    }
    setConflictOpen(false);
  };

  if (detailQuery.isLoading) {
    return (
      <div className="flex h-full min-h-[200px] items-center justify-center">
        <Spin />
      </div>
    );
  }

  if (detailQuery.isError || !data) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <Card className="max-w-[420px] text-center">
          <p className="mb-3" style={{ color: token.colorText }}>
            未找到该概念，可能已在本地目录中被移除。
          </p>
          <Button size="small" onClick={onBackToOrigin}>
            {mode === "drawer" ? "关闭" : "返回上一页"}
          </Button>
        </Card>
      </div>
    );
  }

  const mainSections = (
    <div
      className="space-y-4"
      data-testid="certified-concept-detail"
      data-mode={editMode ? "edit" : "read"}
    >
      {isInvalid && data.format_error ? (
        <FormatErrorBanner formatError={data.format_error} />
      ) : null}

      <ConceptDetailHeaderBar
        variant={mode}
        editMode={editMode}
        conceptName={data.concept.name}
        certification={data.concept.certification}
        formatStatus={data.concept.format_status}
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
          <PropertyTilesBox properties={data.concept.properties} />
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

      {mode === "page" ? (
        <>
          <EvidenceSection
            evidence={data.evidence}
            evidenceByDocument={data.evidence_by_document}
            allSourcesRemoved={data.all_sources_removed}
            onOpenDocument={(docId, lineNo) =>
              onOpenDocument(docId, lineNo, { id: data.concept.id, name: data.concept.name })
            }
            extraContent={
              <WakeupPanel
                conceptId={data.concept.id}
                detail={data}
                onConflict={() => setConflictOpen(true)}
              />
            }
          />
          <FreeBodySection markdown={data.free_body_markdown} />
        </>
      ) : null}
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
