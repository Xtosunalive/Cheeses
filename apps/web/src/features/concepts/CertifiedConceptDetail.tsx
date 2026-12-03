import { ObsidianFileActions, SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { SinglePageView } from "@/components/shell/SinglePageView";
import { ConceptStatusBadge } from "@/components/shell/StatusBadge";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { ApartmentOutlined, SaveOutlined } from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Spin, theme } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  EvidenceSection,
  FormatErrorBanner,
  FreeBodySection,
  RelationsSection,
  useDetailTileStyle,
} from "./CertifiedDetailSections";
import { ConceptBasicsCard } from "./ConceptBasicsCard";
import { KeyPointsCard, PropertiesCard } from "./ConceptEditorCards";
import {
  ChipListEditor,
  type PropertyRow,
  propertiesToRows,
  validateAndBuildConceptInput,
} from "./ConceptFormFields";
import { ConflictDialog } from "./ConflictDialog";
import { CreateRelationDialog } from "./CreateRelationDialog";

export interface CertifiedConceptDetailProps {
  conceptId: string;
  libraryName: string;
  mode?: "page" | "drawer";
  onOpenConcept: (conceptId: string) => void;
  onOpenDocument: (documentId: string) => void;
  onOpenInGraph: (conceptId: string) => void;
  onBackToList: () => void;
  onTitleResolved?: (title: string) => void;
}

export function CertifiedConceptDetail({
  conceptId,
  libraryName,
  mode = "page",
  onOpenConcept,
  onOpenDocument,
  onOpenInGraph,
  onBackToList,
  onTitleResolved,
}: CertifiedConceptDetailProps) {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();

  const detailQuery = useQuery({
    queryKey: queryKeys.conceptDetail(conceptId),
    queryFn: () => apiClient.getConceptDetail(conceptId),
  });

  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [keyPoints, setKeyPoints] = useState<string[]>([""]);
  const [aliases, setAliases] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [propertyRows, setPropertyRows] = useState<PropertyRow[]>([]);
  const [expectedFileSha, setExpectedFileSha] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [relationDialogOpen, setRelationDialogOpen] = useState(false);

  const lastHydratedKeyRef = useRef<string | null>(null);

  const hydrateFromDetail = useCallback(
    (data: NonNullable<typeof detailQuery.data>) => {
      setName(data.concept.name);
      setSummary(data.concept.summary);
      setKeyPoints(data.concept.key_points.length > 0 ? data.concept.key_points : [""]);
      setAliases(data.concept.aliases);
      setTags(data.concept.tags);
      setPropertyRows(propertiesToRows(data.concept.properties));
      setExpectedFileSha(data.file_sha256);
      setFormError(null);
      onTitleResolved?.(data.concept.name);
    },
    [onTitleResolved],
  );

  useEffect(() => {
    const currentData = detailQuery.data;
    if (!currentData) return;
    const versionKey = `${currentData.concept.id}:${currentData.file_sha256}`;
    if (lastHydratedKeyRef.current !== versionKey) {
      lastHydratedKeyRef.current = versionKey;
      hydrateFromDetail(currentData);
    }
  }, [detailQuery.data, hydrateFromDetail]);

  const saveMutation = useMutation({
    mutationFn: (payload: Parameters<typeof apiClient.updateConcept>[1]) =>
      apiClient.updateConcept(conceptId, payload),
    onSuccess: async (res) => {
      setExpectedFileSha(res.file_sha256);
      setFormError(null);
      toast.success("已保存");
      await queryClient.invalidateQueries();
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
    const validated = validateAndBuildConceptInput({
      name,
      summary,
      keyPoints,
      aliases,
      tags,
      propertyRows,
    });
    if (!validated.ok) {
      setFormError(validated.error);
      return;
    }
    setFormError(null);
    saveMutation.mutate({
      ...validated.data,
      expected_file_sha256: expectedFileSha,
    });
  };

  const handleConflictReload = async () => {
    lastHydratedKeyRef.current = null;
    const refetched = await detailQuery.refetch();
    if (refetched.data) {
      lastHydratedKeyRef.current = `${refetched.data.concept.id}:${refetched.data.file_sha256}`;
      hydrateFromDetail(refetched.data);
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

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <Card className="max-w-[420px] text-center">
          <p className="t-14 mb-3" style={{ color: token.colorText }}>
            未找到该概念，可能已在本地目录中被移除。
          </p>
          <Button size="small" onClick={onBackToList}>
            {mode === "drawer" ? "关闭" : "返回概念库"}
          </Button>
        </Card>
      </div>
    );
  }

  const data = detailQuery.data;
  const isInvalid = data.concept.format_status === "invalid";

  const saveActionCluster = (
    <div className="flex shrink-0 items-center gap-2">
      <Button
        type="primary"
        icon={<SaveOutlined />}
        onClick={handleSave}
        loading={saveMutation.isPending}
        disabled={isInvalid}
        data-testid="btn-save-concept"
      >
        {saveMutation.isPending ? "保存中..." : "保存"}
      </Button>
    </div>
  );

  const mainSections = (
    <div className="space-y-4" data-testid="certified-concept-detail">
      {isInvalid && data.format_error ? (
        <FormatErrorBanner formatError={data.format_error} />
      ) : null}

      {mode === "page" ? (
        <div
          className="flex items-center justify-between gap-3 pb-3"
          style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
        >
          <h1 className="t-18 m-0 truncate font-semibold" style={{ color: token.colorText }}>
            {name || data.concept.name}
          </h1>
          {saveActionCluster}
        </div>
      ) : (
        <div
          className="flex items-center justify-between gap-2 pb-2"
          style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
        >
          <span className="t-12" style={{ color: token.colorTextTertiary }}>
            保存后同步概念页，自由正文区原样保留
          </span>
          {saveActionCluster}
        </div>
      )}

      {formError ? (
        <div data-testid="certified-form-error">
          <Alert type="error" showIcon title={formError} />
        </div>
      ) : null}

      <ConceptBasicsCard
        nameInputId="certified-name-input"
        name={name}
        onNameChange={setName}
        nameTestId="certified-name-input"
        summary={summary}
        onSummaryChange={setSummary}
        summaryTestId="certified-summary-input"
        aliases={aliases}
        onAliasesChange={setAliases}
        aliasTestIdPrefix="certified-alias"
        showTagEditor={mode === "drawer"}
        tags={tags}
        onTagsChange={setTags}
        tagTestIdPrefix="certified-tag"
        disabled={isInvalid}
      />

      <KeyPointsCard
        items={keyPoints}
        onChange={setKeyPoints}
        disabled={isInvalid}
        addTestId="btn-add-keypoint"
      />

      <PropertiesCard
        rows={propertyRows}
        onChange={setPropertyRows}
        disabled={isInvalid}
        addTestId="btn-add-property"
      />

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
            allSourcesRemoved={data.all_sources_removed}
            onOpenDocument={onOpenDocument}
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
            <SidePanel title="状态与信息">
              <SidePanelSection title="当前状态">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <ConceptStatusBadge
                      certification={data.concept.certification}
                      formatStatus={data.concept.format_status}
                      testId="detail-status-badge"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {!isInvalid ? (
                      <Button
                        size="small"
                        icon={<ApartmentOutlined />}
                        onClick={() => onOpenInGraph(data.concept.id)}
                        data-testid="btn-open-in-graph"
                      >
                        图谱
                      </Button>
                    ) : null}
                    <ObsidianFileActions
                      libraryName={libraryName}
                      relativePath={data.concept.note_path}
                    />
                  </div>
                </div>
              </SidePanelSection>

              <SidePanelSection title="标签">
                <ChipListEditor
                  items={tags}
                  onChange={setTags}
                  placeholder="输入标签后回车"
                  addButtonLabel="标签"
                  disabled={isInvalid}
                  testIdPrefix="certified-tag"
                />
              </SidePanelSection>
            </SidePanel>
          }
        >
          {mainSections}
        </SinglePageView>
      )}

      <ConflictDialog
        open={conflictOpen}
        conceptName={name || data.concept.name}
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
