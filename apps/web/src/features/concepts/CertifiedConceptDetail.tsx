import { ObsidianFileActions, SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { SinglePageView } from "@/components/shell/SinglePageView";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import { ConceptStatusBadge } from "@/components/ui/StatusBadge";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { formatLocatorLabel } from "@/lib/obsidian";
import { queryKeys } from "@/lib/query-keys";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  FileText,
  Network,
  Plus,
  Save,
  Trash2,
} from "lucide-react";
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
  onOpenConcept: (conceptId: string) => void;
  onOpenDocument: (documentId: string) => void;
  onOpenInGraph: (conceptId: string) => void;
  onBackToList: () => void;
  onTitleResolved?: (title: string) => void;
}

export function CertifiedConceptDetail({
  conceptId,
  libraryName,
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
      <div className="flex h-full items-center justify-center t-13 text-[var(--text-muted)]">
        正在加载概念详情...
      </div>
    );
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="rounded-[10px] border-hairline bg-[var(--surface-elevated)] p-5 text-center space-y-3 max-w-[420px]">
          <p className="t-13 text-[var(--text-primary)]">
            未找到该概念，可能已在本地目录中被移除。
          </p>
          <Button variant="secondary" size="sm" onClick={onBackToList}>
            返回概念库
          </Button>
        </div>
      </div>
    );
  }

  const data = detailQuery.data;
  const isInvalid = data.concept.format_status === "invalid";

  return (
    <>
      <SinglePageView
        sidePanel={
          <SidePanel title="状态与信息">
            <SidePanelSection title="当前状态">
              <div className="flex items-center justify-between">
                <ConceptStatusBadge
                  certification={data.concept.certification}
                  formatStatus={data.concept.format_status}
                  testId="detail-status-badge"
                />
                {!isInvalid ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onOpenInGraph(data.concept.id)}
                    data-testid="btn-open-in-graph"
                  >
                    <Network className="h-3.5 w-3.5" />
                    <span>图谱</span>
                  </Button>
                ) : null}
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

            <SidePanelSection title="本地文件">
              <ObsidianFileActions
                libraryName={libraryName}
                relativePath={data.concept.note_path}
              />
            </SidePanelSection>
          </SidePanel>
        }
      >
        <div className="space-y-5" data-testid="certified-concept-detail">
          {isInvalid && data.format_error ? (
            <div
              className="rounded-[10px] p-4 space-y-2"
              style={{
                backgroundColor: "var(--red-2)",
                borderWidth: "0.5px",
                borderStyle: "solid",
                borderColor: "var(--red-7)",
              }}
              data-testid="format-error-banner"
            >
              <div
                className="flex items-center gap-2 font-semibold t-13"
                style={{ color: "var(--red-11)" }}
              >
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>概念页格式异常（已切换为只读保护）</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 t-12 text-[var(--text-primary)]">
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
                      第 {data.format_error.line} 行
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
              <p
                className="t-12"
                style={{ color: "var(--red-11)" }}
                data-testid="format-error-message"
              >
                {data.format_error.message}
              </p>
              <p className="t-12 text-[var(--text-secondary)]">
                请在 Obsidian 中修复上述错误后，点击顶栏「扫描目录」重新加载。
              </p>
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-3 pb-3 border-b-hairline">
            <h1 className="t-16 font-semibold text-[var(--text-primary)] truncate">
              {name || data.concept.name}
            </h1>
            <div className="flex items-center gap-2 shrink-0">
              {savedFeedback ? (
                <span
                  className="inline-flex items-center gap-1 t-12"
                  style={{ color: "var(--grass-11)" }}
                  data-testid="save-success-indicator"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>已保存</span>
                </span>
              ) : null}
              <Button
                variant="primary"
                size="md"
                onClick={handleSave}
                disabled={isInvalid || saveMutation.isPending}
                data-testid="btn-save-concept"
              >
                <Save className="h-3.5 w-3.5" />
                <span>{saveMutation.isPending ? "保存中..." : "保存"}</span>
              </Button>
            </div>
          </div>

          {formError ? (
            <div
              className="rounded-[6px] px-3.5 py-2.5 t-12"
              style={{
                backgroundColor: "var(--red-3)",
                borderWidth: "0.5px",
                borderStyle: "solid",
                borderColor: "var(--red-6)",
                color: "var(--red-11)",
              }}
              data-testid="certified-form-error"
            >
              {formError}
            </div>
          ) : null}

          <section className="rounded-[10px] border-hairline bg-[var(--surface-elevated)] p-5 space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="certified-name-input"
                className="t-12 font-medium text-[var(--text-secondary)]"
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

            <div className="pt-2 border-t-hairline">
              <KeyPointsEditor
                items={keyPoints}
                onChange={setKeyPoints}
                disabled={isInvalid}
                testIdPrefix="keypoint"
              />
            </div>

            <div className="pt-2 border-t-hairline">
              <PropertiesEditor
                rows={propertyRows}
                onChange={setPropertyRows}
                disabled={isInvalid}
                testIdPrefix="property"
              />
            </div>
          </section>

          <section
            className="rounded-[10px] border-hairline bg-[var(--surface-elevated)] p-5 space-y-3"
            data-testid="concept-relations-section"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="t-13 font-semibold text-[var(--text-primary)]">关联关系</h2>
                <p className="t-12 text-[var(--text-muted)]">仅在已确认概念之间人工建立</p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setRelationDialogOpen(true)}
                disabled={isInvalid}
                data-testid="btn-open-create-relation"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>新建关系</span>
              </Button>
            </div>

            {data.relations.length === 0 ? (
              <div className="rounded-[6px] border-hairline bg-[var(--surface-panel)] px-3 py-2.5 t-12 text-[var(--text-muted)]">
                暂无关联关系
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
                            <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                            <button
                              type="button"
                              onClick={() => onOpenConcept(rel.peer_id)}
                              className="font-medium text-[var(--text-primary)] hover:text-[var(--accent-text)] hover:underline cursor-pointer"
                            >
                              {rel.peer_name}
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => onOpenConcept(rel.peer_id)}
                              className="font-medium text-[var(--text-primary)] hover:text-[var(--accent-text)] hover:underline cursor-pointer"
                            >
                              {rel.peer_name}
                            </button>
                            <Badge tone="slate">{rel.relation_display_name}</Badge>
                            <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                            <span className="text-[var(--text-secondary)]">当前概念</span>
                          </>
                        )}
                      </div>
                      <p className="t-12 text-[var(--text-secondary)]">依据：{rel.rationale}</p>
                    </div>

                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => deleteRelationMutation.mutate(rel.id)}
                      disabled={isInvalid || deleteRelationMutation.isPending}
                      aria-label="删除关系"
                      data-testid="btn-delete-relation"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>删</span>
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section
            className="rounded-[10px] border-hairline bg-[var(--surface-elevated)] p-5 space-y-3"
            data-testid="concept-evidence-section"
          >
            <h2 className="t-13 font-semibold text-[var(--text-primary)]">来源证据</h2>

            {data.all_sources_removed && data.evidence.length > 0 ? (
              <div
                className="rounded-[6px] px-3 py-2 t-12"
                style={{
                  backgroundColor: "var(--amber-3)",
                  borderWidth: "0.5px",
                  borderStyle: "solid",
                  borderColor: "var(--amber-6)",
                  color: "var(--amber-11)",
                }}
                data-testid="all-sources-removed-notice"
              >
                已无来源文档，保留为独立概念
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
                        <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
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
                    <p className="t-13 text-[var(--text-primary)]">{ev.excerpt}</p>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section
            className="rounded-[10px] border-hairline bg-[var(--surface-elevated)] p-5 space-y-2.5"
            data-testid="free-body-readonly"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="t-13 font-semibold text-[var(--text-primary)]">自由正文区</h2>
              <span className="t-12 text-[var(--text-muted)]">
                只读预览，长文请点右侧前往 Obsidian 编辑
              </span>
            </div>
            {data.free_body_markdown.trim() ? (
              <pre className="whitespace-pre-wrap break-words rounded-[6px] border-hairline bg-[var(--surface-panel)] p-3.5 t-13 text-[var(--text-secondary)] font-sans">
                {data.free_body_markdown}
              </pre>
            ) : (
              <div className="rounded-[6px] border-hairline bg-[var(--surface-panel)] px-3 py-2.5 t-12 text-[var(--text-muted)]">
                暂无自由正文内容
              </div>
            )}
          </section>
        </div>
      </SinglePageView>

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
