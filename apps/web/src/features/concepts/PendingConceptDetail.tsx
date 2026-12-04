import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { SinglePageView } from "@/components/shell/SinglePageView";
import { ConceptStatusBadge } from "@/components/shell/StatusBadge";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { ArrowLeftOutlined, CheckOutlined, EyeInvisibleOutlined } from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Popconfirm, Spin, Tag, Typography, theme } from "antd";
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
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!detailQuery.data) return;
    setName(detailQuery.data.name);
    // M9：LLM 发现候选预填 LLM 简介草稿（wikilink 候选无草稿仍为空串）
    setSummary(detailQuery.data.draft_summary ?? "");
    setKeyPoints([""]);
    // M9：同义归并采纳后并入主词的次词别名，作为确认表单别名预填
    setAliases(detailQuery.data.suggested_aliases ?? []);
    setTags([]);
    setPropertyRows([]);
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
    confirmMutation.mutate({
      pending_key: pendingKey,
      ...validated.data,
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

  const actionButtons = (
    <div className={mode === "drawer" ? "flex items-center gap-2" : "flex flex-col gap-2 pt-1.5"}>
      <Button
        type="primary"
        className={mode === "drawer" ? "flex-1" : "w-full"}
        icon={<CheckOutlined />}
        onClick={handleConfirm}
        loading={confirmMutation.isPending}
        disabled={rejectMutation.isPending}
        data-testid="btn-confirm-concept"
      >
        {confirmMutation.isPending ? "落盘中..." : "确认并落盘"}
      </Button>
      <Popconfirm
        title="确认永久忽略该待确认概念？"
        description="忽略后该候选将写入永久驳回记录，以后不会再出现。"
        okText="永久忽略"
        cancelText="取消"
        okButtonProps={{ danger: true, loading: rejectMutation.isPending }}
        onConfirm={handleReject}
      >
        <Button
          className={mode === "drawer" ? "" : "w-full"}
          icon={<EyeInvisibleOutlined />}
          loading={rejectMutation.isPending}
          disabled={confirmMutation.isPending}
          data-testid="btn-reject-concept"
        >
          {rejectMutation.isPending ? "处理中..." : "忽略"}
        </Button>
      </Popconfirm>
    </div>
  );

  const editorSections = (
    <div className="space-y-4" data-testid="pending-concept-detail">
      {mode === "page" ? <SemanticPageTitle title={name || data.name} /> : null}
      {mode === "page" ? (
        <div
          className="flex items-center justify-between gap-3 pb-3"
          style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            {onBackToOrigin ? (
              <Button
                size="small"
                icon={<ArrowLeftOutlined />}
                onClick={onBackToOrigin}
                data-testid="btn-back-to-origin"
              >
                返回上一页
              </Button>
            ) : null}
            <Typography.Title level={4} className="truncate">
              {name || data.name}
            </Typography.Title>
            {/* P-04: the page-level "提炼与确认" stage tag was removed; pending status stays
                solely in the right panel badge + "尚未落盘" note. */}
            {data.pii_tagged ? (
              <Tag
                color="warning"
                style={{ marginInlineEnd: 0 }}
                data-testid="concept-detail-pii-tag"
              >
                PII
              </Tag>
            ) : null}
          </div>
        </div>
      ) : (
        <div style={{ color: token.colorTextTertiary }}>
          对照左侧原文补齐简介与要点，确认后落盘至概念库。
        </div>
      )}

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

      <KeyPointsCard items={keyPoints} onChange={setKeyPoints} addTestId="btn-add-keypoint" />

      <PropertiesCard rows={propertyRows} onChange={setPropertyRows} addTestId="btn-add-property" />

      <EvidenceSection
        evidence={data.evidence}
        evidenceByDocument={data.evidence_by_document}
        allSourcesRemoved={false}
        onOpenDocument={mode === "page" ? onOpenDocument : undefined}
        titleExtra={<span style={{ color: token.colorTextTertiary }}>确认后随概念页内嵌落盘</span>}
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
      // P-01: no visual panel title (semantic name for AT only); badge is self-explanatory,
      // no "当前状态" heading wrapping a single status row.
      sidePanel={
        <SidePanel ariaLabel="状态与操作">
          <SidePanelSection>
            <div className="flex items-center justify-between">
              <ConceptStatusBadge
                certification="pending"
                formatStatus="valid"
                testId="detail-status-badge"
              />
              <span style={{ color: token.colorTextTertiary }}>尚未落盘</span>
            </div>
            {actionButtons}
          </SidePanelSection>

          <SidePanelSection title="标签">
            <ChipListEditor
              items={tags}
              onChange={setTags}
              placeholder="输入标签后回车"
              addButtonLabel="标签"
              testIdPrefix="pending-tag"
            />
          </SidePanelSection>

          <SidePanelSection>
            <p className="m-0" style={{ color: token.colorTextTertiary }}>
              落盘后才生成本地文件并支持关联关系。
            </p>
          </SidePanelSection>
        </SidePanel>
      }
    >
      {editorSections}
    </SinglePageView>
  );
}
