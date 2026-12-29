import { SinglePageView } from "@/components/shell/SinglePageView";
import { CertifiedDetailMainSections } from "./CertifiedDetailMainSections";
import { ConceptDetailSidePanel } from "./ConceptDetailSidePanel";
import { ConceptDetailErrorCard, ConceptDetailLoading } from "./ConceptDetailStates";
import { ConflictDialog } from "./ConflictDialog";
import { CreateRelationDialog } from "./CreateRelationDialog";
import { useCertifiedConceptEditor } from "./useCertifiedConceptEditor";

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
  const editor = useCertifiedConceptEditor(conceptId, onTitleResolved);
  const { detailQuery, data } = editor;

  const handleBackToOrigin = () => {
    if (editor.editMode && editor.dirty) {
      editor.confirmDiscardThen(onBackToOrigin);
      return;
    }
    if (editor.editMode) editor.exitEditMode();
    onBackToOrigin();
  };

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
      isInvalid={data.concept.format_status === "invalid"}
      editMode={editor.editMode}
      dirty={editor.dirty}
      savePending={editor.saveMutation.isPending}
      deleteRelationPending={editor.deleteRelationMutation.isPending}
      formError={editor.formError}
      form={editor.form}
      duplicateNameCount={editor.duplicateNameCount}
      knownPropertyKeys={editor.knownKeysQuery.data?.known_property_keys ?? []}
      removedEvidenceKeys={editor.removedEvidenceKeys}
      reloadNonce={editor.reloadNonce}
      onSyncDirty={editor.syncDirty}
      onBackToOrigin={handleBackToOrigin}
      onEnterEdit={editor.enterEditMode}
      onSave={editor.handleSave}
      onCancelEdit={editor.handleCancelEdit}
      onOpenConcept={onOpenConcept}
      onOpenPendingConcept={onOpenPendingConcept}
      onOpenDocument={onOpenDocument}
      onDeleteRelation={(relationId) => editor.deleteRelationMutation.mutate(relationId)}
      onOpenCreateRelation={() => editor.setRelationDialogOpen(true)}
      onRemoveEvidenceKey={(key) => editor.setRemovedEvidenceKeys((prev) => [...prev, key])}
      onRestoreEvidence={() => editor.setRemovedEvidenceKeys([])}
      onConflict={(ctx) => {
        editor.setConflictContext(ctx ?? null);
        editor.setConflictOpen(true);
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
        open={editor.conflictOpen}
        conceptName={data.concept.name}
        onReloadDisk={editor.handleConflictReload}
        onCancel={() => {
          editor.setConflictOpen(false);
          editor.setConflictContext(null);
        }}
        isReloading={detailQuery.isFetching}
        conflictContext={editor.conflictContext}
        onProposalCreated={() => {
          editor.setConflictOpen(false);
          editor.setConflictContext(null);
          if (editor.editMode) editor.exitEditMode();
        }}
      />

      <CreateRelationDialog
        open={editor.relationDialogOpen}
        sourceConceptId={data.concept.id}
        sourceConceptName={data.concept.name}
        onClose={() => editor.setRelationDialogOpen(false)}
      />
    </>
  );
}
