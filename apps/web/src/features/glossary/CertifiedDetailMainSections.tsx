import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { conceptDisplayName } from "@/lib/concept-identity";
import { toast } from "@/lib/toast";
import type { ConceptDetailResponse } from "@cheeses/shared";
import { Alert, Button, type FormInstance, Tabs } from "antd";
import { type ReactNode, useState } from "react";
import { EvidenceSection, FormatErrorBanner, RelationsSection } from "./CertifiedDetailSections";
import { ConceptAssetsTab } from "./ConceptAssetsTab";
import { ConceptDetailEditForm, type ConceptEditFormValues } from "./ConceptDetailEditForm";
import { ConceptDetailHeaderBar } from "./ConceptDetailHeaderBar";
import {
  DetailSectionLabel,
  KeyPointsBox,
  PropertyList,
  SummaryBox,
} from "./ConceptDetailReadSections";
import { ConceptGraphTab } from "./ConceptGraphTab";
import { ConceptPropertiesTab } from "./ConceptPropertiesTab";
import { ConceptRecordsTab } from "./ConceptRecordsTab";
import { ConceptTermsTab } from "./ConceptTermsTab";
import type { ConflictProposalContext } from "./ConflictDialog";
import { evidenceKey } from "./evidence-line";

export interface CertifiedDetailMainSectionsProps {
  mode: "page" | "drawer";
  data: ConceptDetailResponse;
  isInvalid: boolean;
  editMode: boolean;
  dirty: boolean;
  savePending: boolean;
  deleteRelationPending: boolean;
  formError: string | null;
  form: FormInstance<ConceptEditFormValues>;
  knownPropertyKeys: string[];
  duplicateNameCount?: number;
  removedEvidenceKeys: string[];
  reloadNonce?: number;
  onSyncDirty: () => void;
  onBackToOrigin: () => void;
  onEnterEdit: () => void;
  onSave: () => void;
  onCancelEdit: () => void;
  onOpenConcept: (conceptId: string) => void;
  onOpenPendingConcept: (pendingKey: string) => void;
  onOpenDocument: (
    documentId: string,
    lineNo?: number,
    fromConcept?: { id: string; name: string },
  ) => void;
  onDeleteRelation: (relationId: string) => void;
  onOpenCreateRelation: () => void;
  onRemoveEvidenceKey: (key: string) => void;
  onRestoreEvidence: () => void;
  onConflict: (ctx?: ConflictProposalContext) => void;
  onOpenInGraph?: (conceptId: string) => void;
}

function buildConceptDetailTabItems(params: {
  data: ConceptDetailResponse;
  overviewBody: ReactNode;
  isInvalid: boolean;
  reloadNonce: number;
  deleteRelationPending: boolean;
  onOpenConcept: (conceptId: string) => void;
  onOpenPendingConcept?: ((pendingKey: string) => void) | undefined;
  onOpenDocument: (
    documentId: string,
    lineNo?: number,
    fromConcept?: { id: string; name: string },
  ) => void;
  onOpenInGraph?: ((conceptId: string) => void) | undefined;
  onDeleteRelation: (relationId: string) => void;
  onOpenCreateRelation: () => void;
  onConflict: () => void;
}) {
  const {
    data,
    overviewBody,
    isInvalid,
    reloadNonce,
    deleteRelationPending,
    onOpenConcept,
    onOpenPendingConcept,
    onOpenDocument,
    onOpenInGraph,
    onDeleteRelation,
    onOpenCreateRelation,
    onConflict,
  } = params;
  return [
    {
      key: "overview",
      label: <span data-testid="concept-tab-overview">概览</span>,
      children: overviewBody,
    },
    {
      key: "terms",
      label: <span data-testid="concept-tab-terms">术语</span>,
      children: (
        <ConceptTermsTab
          data={data}
          disabled={isInvalid}
          reloadNonce={reloadNonce}
          onOpenConcept={onOpenConcept}
          onConflict={onConflict}
        />
      ),
    },
    {
      key: "assets",
      label: <span data-testid="concept-tab-assets">资产</span>,
      children: <ConceptAssetsTab data={data} onOpenDocument={onOpenDocument} />,
    },
    {
      key: "graph",
      label: <span data-testid="concept-tab-graph">关系图谱</span>,
      children: (
        <ConceptGraphTab
          data={data}
          disabled={isInvalid}
          deleteRelationPending={deleteRelationPending}
          onOpenConcept={onOpenConcept}
          {...(onOpenPendingConcept ? { onOpenPendingConcept } : {})}
          onOpenInGraph={onOpenInGraph ?? (() => undefined)}
          onDeleteRelation={onDeleteRelation}
          onOpenCreateRelation={onOpenCreateRelation}
        />
      ),
    },
    {
      key: "properties",
      label: <span data-testid="concept-tab-properties">自定义属性</span>,
      children: (
        <ConceptPropertiesTab
          data={data}
          disabled={isInvalid}
          reloadNonce={reloadNonce}
          onConflict={onConflict}
        />
      ),
    },
    {
      key: "records",
      label: <span data-testid="concept-tab-records">记录</span>,
      children: <ConceptRecordsTab conceptId={data.concept.id} />,
    },
  ];
}

export function CertifiedDetailMainSections({
  mode,
  data,
  isInvalid,
  editMode,
  dirty,
  savePending,
  deleteRelationPending,
  formError,
  form,
  knownPropertyKeys,
  duplicateNameCount = 1,
  removedEvidenceKeys,
  reloadNonce = 0,
  onSyncDirty,
  onBackToOrigin,
  onEnterEdit,
  onSave,
  onCancelEdit,
  onOpenConcept,
  onOpenPendingConcept,
  onOpenDocument,
  onDeleteRelation,
  onOpenCreateRelation,
  onRemoveEvidenceKey,
  onRestoreEvidence,
  onConflict,
  onOpenInGraph,
}: CertifiedDetailMainSectionsProps) {
  const [activeTab, setActiveTab] = useState("overview");
  const freeBodyMarkdown = data.free_body_markdown?.replace(/^##\s+说明与思考\s*(\r?\n)?/, "");

  const handleEnterEdit = () => {
    setActiveTab("overview");
    onEnterEdit();
  };

  const overviewBody = (
    <div className="flex flex-col gap-7 pt-2">
      {editMode ? (
        <ConceptDetailEditForm
          form={form}
          conceptId={data.concept.id}
          knownPropertyKeys={knownPropertyKeys}
          onValuesChange={onSyncDirty}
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
        deletePending={deleteRelationPending}
        onOpenConcept={onOpenConcept}
        onDeleteRelation={onDeleteRelation}
        onOpenCreateRelation={onOpenCreateRelation}
      />

      {mode === "page" ? (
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
          onRemoveEvidence={editMode ? (ev) => onRemoveEvidenceKey(evidenceKey(ev)) : undefined}
          removeDisabled={savePending}
          freshnessContext={
            !editMode && !isInvalid
              ? {
                  conceptId: data.concept.id,
                  fileSha256: data.file_sha256,
                  concept: data.concept,
                  onConflict: () => onConflict(),
                  onEnterEdit,
                }
              : undefined
          }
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
                onClick={onRestoreEvidence}
                data-testid="btn-restore-edit-evidence"
              >
                恢复已移除（{removedEvidenceKeys.length}）
              </Button>
            ) : undefined
          }
        />
      ) : null}

      {freeBodyMarkdown?.trim() ? (
        <section className="space-y-2" data-testid="free-body-readonly">
          <DetailSectionLabel label="说明与思考" />
          <div className="whitespace-pre-wrap">{freeBodyMarkdown}</div>
        </section>
      ) : null}
    </div>
  );

  return (
    <div
      className="flex flex-col gap-5"
      data-testid="certified-concept-detail"
      data-mode={editMode ? "edit" : "read"}
    >
      {mode === "page" ? (
        <SemanticPageTitle title={conceptDisplayName(data.concept, duplicateNameCount)} />
      ) : null}
      {isInvalid && data.format_error ? (
        <FormatErrorBanner formatError={data.format_error} />
      ) : null}

      <ConceptDetailHeaderBar
        variant={mode}
        editMode={editMode}
        conceptName={conceptDisplayName(data.concept, duplicateNameCount)}
        certification={data.concept.certification}
        formatStatus={data.concept.format_status}
        piiTagged={data.pii_tagged}
        editDisabled={isInvalid}
        saveDisabled={!dirty || isInvalid}
        saveLoading={savePending}
        cancelDisabled={savePending}
        onBackToOrigin={onBackToOrigin}
        onEnterEdit={handleEnterEdit}
        onSave={onSave}
        onCancelEdit={onCancelEdit}
      />

      {formError ? (
        <div data-testid="certified-form-error">
          <Alert type="error" showIcon title={formError} />
        </div>
      ) : null}

      {mode === "page" ? (
        <Tabs
          key={data.concept.id}
          activeKey={editMode ? "overview" : activeTab}
          onChange={(key) => {
            if (!editMode) {
              setActiveTab(key);
              return;
            }
            if (dirty) {
              toast.info("请先保存或取消当前编辑，再切换页签");
              return;
            }
            onCancelEdit();
            setActiveTab(key);
          }}
          items={buildConceptDetailTabItems({
            data,
            overviewBody,
            isInvalid,
            reloadNonce,
            deleteRelationPending,
            onOpenConcept,
            onOpenPendingConcept,
            onOpenDocument,
            onOpenInGraph,
            onDeleteRelation,
            onOpenCreateRelation,
            onConflict,
          })}
        />
      ) : (
        overviewBody
      )}
    </div>
  );
}
