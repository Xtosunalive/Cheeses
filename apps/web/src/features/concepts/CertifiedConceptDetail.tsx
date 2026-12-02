import { ObsidianFileActions, SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { SinglePageView } from "@/components/shell/SinglePageView";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import { ConceptStatusBadge } from "@/components/ui/StatusBadge";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { formatLocatorLabel } from "@/lib/obsidian";
import { queryKeys } from "@/lib/query-keys";
import {
  ApartmentOutlined,
  ArrowRightOutlined,
  CheckOutlined,
  DeleteOutlined,
  FileTextOutlined,
  PlusOutlined,
  SaveOutlined,
} from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Card, Spin } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChipListEditor,
  KeyPointsEditor,
  PropertiesEditor,
  type PropertyRow,
  SummaryField,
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
  const [savedFeedback, setSavedFeedback] = useState(false);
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
      setSavedFeedback(true);
      window.setTimeout(() => setSavedFeedback(false), 1800);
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
        <Card className="text-center max-w-[420px]">
          <p className="t-13 text-[var(--text-primary)] mb-3">
            未找到该概念，可能已在本地目录中被移除。
          </p>
          <Button variant="secondary" size="sm" onClick={onBackToList}>
            {mode === "drawer" ? "关闭" : "返回概念库"}
          </Button>
        </Card>
      </div>
    );
  }

  const data = detailQuery.data;
  const isInvalid = data.concept.format_status === "invalid";

  const saveActionCluster = (
    <div className="flex items-center gap-2 shrink-0">
      {savedFeedback ? (
        <span
          className="inline-flex items-center gap-1 t-12"
          style={{ color: "var(--grass-11)" }}
          data-testid="save-success-indicator"
        >
          <CheckOutlined />
          <span>已保存</span>
        </span>
      ) : null}
      <Button
        variant="primary"
        size="md"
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
        <div data-testid="format-error-banner">
          <Alert
            type="error"
            showIcon
            title="概念页格式异常（已切换为只读保护）"
            description={
              <div className="space-y-1.5 pt-1">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 t-12">
                  <div>
                    <span className="text-[var(--text-muted)]">文件：</span>
                    <span className="font-mono" data-testid="format-error-file">
                      {data.format_error.file}
                    </span>
                  </div>
                  {data.format_error.line ? (
                    <div>
                      <span className="text-[var(--text-muted)]">行号：</span>
                      <span className="tabular-nums font-medium" data-testid="format-error-line">
                        L{data.format_error.line}
                      </span>
                    </div>
                  ) : null}
                  {data.format_error.field ? (
                    <div>
                      <span className="text-[var(--text-muted)]">字段：</span>
                      <span className="font-mono font-medium" data-testid="format-error-field">
                        {data.format_error.field}
                      </span>
                    </div>
                  ) : null}
                </div>
                <p className="t-12 m-0" data-testid="format-error-message">
                  {data.format_error.message}
                </p>
                <p className="t-12 text-[var(--text-secondary)] m-0">
                  请在 Obsidian 中修复上述错误后，点击顶栏「扫描目录」重新加载。
                </p>
              </div>
            }
          />
        </div>
      ) : null}

      {mode === "page" ? (
        <div className="flex items-center justify-between gap-3 pb-3 border-b-hairline">
          <h1 className="t-16 font-semibold text-[var(--text-primary)] truncate m-0">
            {name || data.concept.name}
          </h1>
          {saveActionCluster}
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 pb-2 border-b-hairline">
          <span className="t-12 text-[var(--text-muted)]">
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

      {/* Section 1: Basic Info & Summary (aligned to auto-ontology SinglePageComposer) */}
      <Card size="small" title="基本信息与简介">
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="certified-name-input"
              className="t-12 font-medium text-[var(--text-secondary)] block"
            >
              概念名称<span style={{ color: "var(--red-10)" }}> *</span>
            </label>
            <Input
              id="certified-name-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={isInvalid}
              data-testid="certified-name-input"
            />
          </div>

          <SummaryField
            value={summary}
            onChange={setSummary}
            disabled={isInvalid}
            testId="certified-summary-input"
          />

          <ChipListEditor
            label="别名"
            items={aliases}
            onChange={setAliases}
            placeholder="输入别名后回车"
            addButtonLabel="别名"
            disabled={isInvalid}
            testIdPrefix="certified-alias"
          />

          {mode === "drawer" ? (
            <ChipListEditor
              label="标签"
              items={tags}
              onChange={setTags}
              placeholder="输入标签后回车"
              addButtonLabel="标签"
              disabled={isInvalid}
              testIdPrefix="certified-tag"
            />
          ) : null}
        </div>
      </Card>

      {/* Section 2: Key Points */}
      <Card
        size="small"
        title={
          <span>
            核心要点<span style={{ color: "var(--red-10)" }}> *</span>
            <span className="ml-2 t-12 font-normal text-[var(--text-muted)] tabular-nums">
              （1–5 条）
            </span>
          </span>
        }
        extra={
          !isInvalid ? (
            <Button
              variant="secondary"
              size="sm"
              icon={<PlusOutlined />}
              onClick={() => setKeyPoints((prev) => [...prev, ""])}
              disabled={keyPoints.length >= 5}
              data-testid="btn-add-keypoint"
            >
              要点
            </Button>
          ) : null
        }
      >
        <KeyPointsEditor
          items={keyPoints}
          onChange={setKeyPoints}
          disabled={isInvalid}
          hideLabel
          testIdPrefix="keypoint"
        />
      </Card>

      {/* Section 3: Freeform Properties */}
      <Card
        size="small"
        title={
          <span>
            自由属性
            <span className="ml-2 t-12 font-normal text-[var(--text-muted)]">
              （选填，属性名唯一）
            </span>
          </span>
        }
        extra={
          !isInvalid ? (
            <Button
              variant="secondary"
              size="sm"
              icon={<PlusOutlined />}
              onClick={() =>
                setPropertyRows((prev) => [
                  ...prev,
                  { id: `prop-${Date.now()}-${prev.length}`, key: "", value: "" },
                ])
              }
              data-testid="btn-add-property"
            >
              添加属性
            </Button>
          ) : null
        }
      >
        <PropertiesEditor
          rows={propertyRows}
          onChange={setPropertyRows}
          disabled={isInvalid}
          hideLabel
          testIdPrefix="property"
        />
      </Card>

      {/* Section 4: Explicit Relations */}
      <div data-testid="concept-relations-section">
        <Card
          size="small"
          title="关联关系"
          extra={
            <Button
              variant="secondary"
              size="sm"
              icon={<PlusOutlined />}
              onClick={() => setRelationDialogOpen(true)}
              disabled={isInvalid}
              data-testid="btn-open-create-relation"
            >
              新建关系
            </Button>
          }
        >
          {data.relations.length === 0 ? (
            <div className="rounded-[6px] border-hairline bg-[var(--surface-panel)] px-3 py-2.5 t-12 text-[var(--text-muted)]">
              暂无关联关系（仅在已确认概念之间人工建立）
            </div>
          ) : (
            <div className="space-y-2">
              {data.relations.map((rel) => (
                <div
                  key={rel.id}
                  className="flex items-start justify-between gap-3 rounded-[6px] border-hairline bg-[var(--surface-panel)] px-3 py-2.5"
                  data-testid="concept-relation-item"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-1.5 flex-wrap t-13">
                      {rel.direction === "outgoing" ? (
                        <>
                          <Badge tone="indigo">{rel.relation_display_name}</Badge>
                          <ArrowRightOutlined className="text-[11px] text-[var(--text-muted)]" />
                          <button
                            type="button"
                            onClick={() => onOpenConcept(rel.peer_id)}
                            className="font-medium text-[var(--text-primary)] hover:text-[var(--accent-text)] hover:underline cursor-pointer bg-transparent border-0 p-0"
                          >
                            {rel.peer_name}
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => onOpenConcept(rel.peer_id)}
                            className="font-medium text-[var(--text-primary)] hover:text-[var(--accent-text)] hover:underline cursor-pointer bg-transparent border-0 p-0"
                          >
                            {rel.peer_name}
                          </button>
                          <Badge tone="slate">{rel.relation_display_name}</Badge>
                          <ArrowRightOutlined className="text-[11px] text-[var(--text-muted)]" />
                          <span className="text-[var(--text-secondary)]">当前概念</span>
                        </>
                      )}
                    </div>
                    <p className="t-12 text-[var(--text-secondary)] m-0">依据：{rel.rationale}</p>
                  </div>

                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<DeleteOutlined />}
                    onClick={() => deleteRelationMutation.mutate(rel.id)}
                    disabled={isInvalid || deleteRelationMutation.isPending}
                    aria-label="删除关系"
                    data-testid="btn-delete-relation"
                  >
                    删
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Section 5 & 6: Evidence & Free Body (shown in full page mode; compact evidence in drawer) */}
      {mode === "page" ? (
        <>
          <div data-testid="concept-evidence-section">
            <Card size="small" title="来源证据">
              <div className="space-y-2.5">
                {data.all_sources_removed && data.evidence.length > 0 ? (
                  <div data-testid="all-sources-removed-notice">
                    <Alert type="warning" showIcon title="已无来源文档，保留为独立概念" />
                  </div>
                ) : null}

                {data.evidence.length === 0 ? (
                  <div className="rounded-[6px] border-hairline bg-[var(--surface-panel)] px-3 py-2.5 t-12 text-[var(--text-muted)]">
                    暂无关联来源文档（手动新建概念）
                  </div>
                ) : (
                  <div className="space-y-2">
                    {data.evidence.map((ev, index) => (
                      <div
                        key={`${ev.document_id}-${ev.locator}-${index}`}
                        className="rounded-[6px] border-hairline bg-[var(--surface-panel)] p-3 space-y-1.5"
                        data-testid="concept-evidence-item"
                      >
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2 flex-wrap t-12 text-[var(--text-secondary)]">
                            <FileTextOutlined className="text-[var(--text-muted)]" />
                            <span className="font-mono">{ev.relative_path}</span>
                            <span className="text-[var(--text-muted)]">
                              {formatLocatorLabel(ev.locator)}
                            </span>
                            {!ev.source_exists ? (
                              <Badge tone="slate" data-testid="evidence-source-removed">
                                原文件已移除
                              </Badge>
                            ) : ev.source_status === "drifted" ? (
                              <Badge tone="amber">原文有改动</Badge>
                            ) : null}
                          </div>

                          {ev.source_exists ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => onOpenDocument(ev.document_id)}
                            >
                              查看原文文档
                            </Button>
                          ) : null}
                        </div>
                        <p className="t-13 text-[var(--text-primary)] m-0">{ev.excerpt}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Card>
          </div>

          <div data-testid="free-body-readonly">
            <Card
              size="small"
              title="自由正文区"
              extra={
                <span className="t-12 text-[var(--text-muted)]">
                  只读预览，长文请点右侧前往 Obsidian 编辑
                </span>
              }
            >
              {data.free_body_markdown.trim() ? (
                <pre className="whitespace-pre-wrap break-words rounded-[6px] border-hairline bg-[var(--surface-panel)] p-3.5 t-13 text-[var(--text-secondary)] font-sans m-0">
                  {data.free_body_markdown}
                </pre>
              ) : (
                <div className="rounded-[6px] border-hairline bg-[var(--surface-panel)] px-3 py-2.5 t-12 text-[var(--text-muted)]">
                  暂无自由正文内容
                </div>
              )}
            </Card>
          </div>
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
                  <div className="flex items-center flex-wrap gap-1.5">
                    {!isInvalid ? (
                      <Button
                        variant="secondary"
                        size="sm"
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
