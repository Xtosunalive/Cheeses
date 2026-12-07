import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { SinglePageView } from "@/components/shell/SinglePageView";
import { ConceptStatusBadge, PiiBadge } from "@/components/shell/StatusBadge";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Popconfirm, Spin, Tooltip, Typography, theme } from "antd";
import { ArrowLeft } from "lucide-react";
import { useEffect, useState } from "react";
import { EvidenceSection } from "./CertifiedDetailSections";
import { ConceptBasicsCard } from "./ConceptBasicsCard";
import { KeyPointsCard, PropertiesCard } from "./ConceptEditorCards";
import {
  ChipListEditor,
  type PropertyRow,
  validateAndBuildConceptInput,
} from "./ConceptFormFields";
import { DuplicateNameAlert } from "./DuplicateNameAlert";
import { PendingDomainSelect } from "./PendingDomainSelect";
import { evidenceKey } from "./evidence-line";

export interface PendingConceptDetailProps {
  pendingKey: string;
  mode?: "page" | "drawer";
  suggestedTags?: string[];
  onConfirmed: (conceptId: string) => void;
  onRejected: () => void;
  onBackToOrigin?: () => void;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
  onTitleResolved?: (title: string) => void;
}

export function PendingConceptDetail({
  pendingKey,
  mode = "page",
  suggestedTags,
  onConfirmed,
  onRejected,
  onBackToOrigin,
  onOpenDocument,
  onTitleResolved,
}: PendingConceptDetailProps) {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();
  const detailQuery = useQuery({
    queryKey: queryKeys.pendingConceptDetail(pendingKey),
    queryFn: () => apiClient.getPendingConceptDetail(pendingKey),
  });

  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [keyPoints, setKeyPoints] = useState<string[]>([""]);
  const [aliases, setAliases] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [propertyRows, setPropertyRows] = useState<PropertyRow[]>([]);
  const [removedEvidenceKeys, setRemovedEvidenceKeys] = useState<string[]>([]);
  // v2.0（ADR-095 ④）：所属知识域预填读侧推导的建议域；清空则确认时落默认域
  const [domainIds, setDomainIds] = useState<string[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!detailQuery.data) return;
    setName(detailQuery.data.name);
    setDomainIds(detailQuery.data.suggested_domain_ids ?? []);
    // M9 / v1.4：LLM 发现候选全量预填简介、要点与自由属性草稿（wikilink/手暂存无草稿回落空白）
    setSummary(detailQuery.data.draft_summary ?? "");
    const prefilledPoints = (detailQuery.data.draft_key_points ?? [])
      .map((point) => point.trim())
      .filter(Boolean);
    setKeyPoints(prefilledPoints.length > 0 ? prefilledPoints : [""]);
    // M9：同义归并采纳后并入主词的次词别名，作为确认表单别名预填
    setAliases(detailQuery.data.suggested_aliases ?? []);
    setTags([]);
    const prefilledProperties: PropertyRow[] = Object.entries(
      detailQuery.data.draft_properties ?? {},
    ).map(([key, value], idx) => ({
      id: `pending-prop-${idx}-${key}`,
      key,
      value: String(value),
    }));
    setPropertyRows(prefilledProperties);
    setRemovedEvidenceKeys([]);
    setErrorMsg(null);
    onTitleResolved?.(detailQuery.data.name);
  }, [detailQuery.data, onTitleResolved]);

  const confirmMutation = useMutation({
    mutationFn: apiClient.confirmConcept,
    onSuccess: async (res) => {
      await queryClient.invalidateQueries();
      toast.success("概念已确认并落盘");
      onConfirmed(res.concept.id);
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : "确认并落盘失败，请重试。");
    },
  });

  const rejectMutation = useMutation({
    mutationFn: apiClient.rejectConcept,
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      toast.info("已忽略该待确认概念");
      onRejected();
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : "忽略失败，请重试。");
    },
  });

  const handleConfirm = () => {
    const validated = validateAndBuildConceptInput({
      name,
      summary,
      keyPoints,
      aliases,
      tags,
      propertyRows,
    });
    if (!validated.ok) {
      setErrorMsg(validated.error);
      return;
    }
    setErrorMsg(null);
    const removedSet = new Set(removedEvidenceKeys);
    const selectedEvidence =
      removedSet.size > 0 && detailQuery.data
        ? detailQuery.data.evidence
            .filter((ev) => !removedSet.has(evidenceKey(ev)))
            .map(({ document_id, relative_path, content_hash, locator, excerpt }) => ({
              document_id,
              relative_path,
              content_hash,
              locator,
              excerpt,
            }))
        : undefined;
    confirmMutation.mutate({
      pending_key: pendingKey,
      ...validated.data,
      ...(selectedEvidence ? { evidence: selectedEvidence } : {}),
      ...(domainIds.length > 0 ? { domain_ids: domainIds } : {}),
    });
  };

  const handleReject = () => {
    setErrorMsg(null);
    rejectMutation.mutate({ pending_key: pendingKey });
  };

  if (detailQuery.isLoading) {
    return (
      <div className="flex h-full min-h-[200px] items-center justify-center">
        <Spin />
      </div>
    );
  }

  // AC-R7-07 诚实四态：按 ApiClientError.status 分流 404 与网络/服务错误，就近重试
  if (detailQuery.isError || !detailQuery.data) {
    const isNotFound =
      detailQuery.error instanceof ApiClientError && detailQuery.error.status === 404;
    return (
      <div className="flex h-full items-center justify-center p-6">
        <Card className="w-full max-w-[420px] text-center">
          {isNotFound ? (
            <>
              <p className="mb-3" style={{ color: token.colorText }}>
                该待确认概念不存在或已被处理。
              </p>
              <Button size="small" onClick={onRejected}>
                {mode === "drawer" ? "关闭" : "返回概念库"}
              </Button>
            </>
          ) : (
            <QueryErrorState
              error={detailQuery.error}
              onRetry={() => void detailQuery.refetch()}
              compact
              extraAction={{
                label: mode === "drawer" ? "关闭" : "返回概念库",
                onClick: onRejected,
              }}
            />
          )}
        </Card>
      </div>
    );
  }

  const data = detailQuery.data;
  const removedSet = new Set(removedEvidenceKeys);
  const visibleEvidence =
    removedSet.size > 0
      ? data.evidence.filter((ev) => !removedSet.has(evidenceKey(ev)))
      : data.evidence;

  const actionButtons = (
    <div className="flex shrink-0 items-center gap-2">
      <Popconfirm
        title="确认永久忽略该待确认概念？"
        description="忽略后该候选将写入永久驳回记录，以后不会再出现。"
        okText="永久忽略"
        cancelText="取消"
        okButtonProps={{ danger: true, loading: rejectMutation.isPending }}
        onConfirm={handleReject}
      >
        <Button
          loading={rejectMutation.isPending}
          disabled={confirmMutation.isPending}
          data-testid="btn-reject-concept"
        >
          {rejectMutation.isPending ? "处理中..." : "忽略"}
        </Button>
      </Popconfirm>
      <Button
        type="primary"
        className={mode === "drawer" ? "flex-1" : undefined}
        onClick={handleConfirm}
        loading={confirmMutation.isPending}
        disabled={rejectMutation.isPending}
        data-testid="btn-confirm-concept"
      >
        {confirmMutation.isPending ? "落盘中..." : "确认并落盘"}
      </Button>
    </div>
  );

  const editorSections = (
    <div className="flex flex-col gap-7" data-testid="pending-concept-detail">
      {mode === "page" ? <SemanticPageTitle title={name || data.name} /> : null}
      {mode === "page" ? (
        <div
          className="flex items-center justify-between gap-3 pb-3"
          style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            {onBackToOrigin ? (
              <Tooltip title="返回上一页" trigger={["hover", "focus"]}>
                <Button
                  size="small"
                  aria-label="返回上一页"
                  icon={<ArrowLeft />}
                  onClick={onBackToOrigin}
                  data-testid="btn-back-to-origin"
                />
              </Tooltip>
            ) : null}
            <Typography.Title level={3} className="truncate">
              {name || data.name}
            </Typography.Title>
            <ConceptStatusBadge
              certification="pending"
              formatStatus="valid"
              testId="detail-status-badge"
            />
            {data.pii_tagged ? <PiiBadge testId="concept-detail-pii-tag" /> : null}
          </div>
          {actionButtons}
        </div>
      ) : (
        <div
          className="flex items-center justify-between gap-2 pb-2"
          style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <ConceptStatusBadge
              certification="pending"
              formatStatus="valid"
              testId="detail-status-badge"
            />
            {data.pii_tagged ? <PiiBadge testId="concept-detail-pii-tag" /> : null}
          </div>
        </div>
      )}

      <Alert
        type="info"
        showIcon
        title="出处摘录将对团队可见：确认并落盘后，本概念的来源摘录将对所有协作成员可见。"
        data-testid="confirm-excerpt-visibility-notice"
      />

      {errorMsg ? (
        <div data-testid="pending-form-error">
          <Alert type="error" showIcon title={errorMsg} />
        </div>
      ) : null}

      <DuplicateNameAlert candidateName={name} candidateAliases={aliases} />

      <ConceptBasicsCard
        nameInputId="pending-name-input"
        name={name}
        onNameChange={setName}
        nameTestId="pending-name-input"
        summary={summary}
        onSummaryChange={setSummary}
        summaryTestId="pending-summary-input"
        aliases={aliases}
        onAliasesChange={setAliases}
        aliasTestIdPrefix="pending-alias"
        showTagEditor={mode === "drawer"}
        tags={tags}
        onTagsChange={setTags}
        tagTestIdPrefix="pending-tag"
        suggestedTags={suggestedTags}
        tagSuggestionLabel="来自原文标签"
      />

      {mode === "drawer" ? (
        <PendingDomainSelect
          value={domainIds}
          onChange={setDomainIds}
          disabled={confirmMutation.isPending || rejectMutation.isPending}
        />
      ) : null}

      <KeyPointsCard items={keyPoints} onChange={setKeyPoints} addTestId="btn-add-keypoint" />

      <PropertiesCard rows={propertyRows} onChange={setPropertyRows} addTestId="btn-add-property" />

      <EvidenceSection
        evidence={visibleEvidence}
        evidenceByDocument={removedSet.size > 0 ? undefined : data.evidence_by_document}
        allSourcesRemoved={false}
        onOpenDocument={mode === "page" ? onOpenDocument : undefined}
        onRemoveEvidence={(ev) => setRemovedEvidenceKeys((prev) => [...prev, evidenceKey(ev)])}
        minEvidenceCount={1}
        removeDisabled={confirmMutation.isPending || rejectMutation.isPending}
        titleExtra={
          <span className="inline-flex items-center gap-2">
            {removedSet.size > 0 ? (
              <Button
                type="link"
                size="small"
                className="h-auto! px-0! py-0!"
                onClick={() => setRemovedEvidenceKeys([])}
                data-testid="btn-restore-pending-evidence"
              >
                恢复已移除（{removedSet.size}）
              </Button>
            ) : null}
            <span style={{ color: token.colorTextTertiary }}>确认后随概念页内嵌落盘</span>
          </span>
        }
      />

      {mode === "drawer" ? (
        <div
          className="sticky bottom-0 pt-3 pb-1"
          style={{
            background: token.colorBgContainer,
            borderTop: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          {actionButtons}
        </div>
      ) : null}
    </div>
  );

  if (mode === "drawer") {
    return editorSections;
  }

  return (
    <SinglePageView
      sidePanel={
        <SidePanel ariaLabel="所属知识域与标签">
          <SidePanelSection title="所属知识域" count={domainIds.length}>
            <PendingDomainSelect
              value={domainIds}
              onChange={setDomainIds}
              showLabel={false}
              disabled={confirmMutation.isPending || rejectMutation.isPending}
            />
          </SidePanelSection>
          <SidePanelSection title="标签" count={tags.length}>
            <ChipListEditor
              items={tags}
              onChange={setTags}
              placeholder="输入标签后回车"
              addButtonLabel="标签"
              testIdPrefix="pending-tag"
            />
          </SidePanelSection>
        </SidePanel>
      }
    >
      {editorSections}
    </SinglePageView>
  );
}
