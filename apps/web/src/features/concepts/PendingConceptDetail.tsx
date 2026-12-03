import { SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { SinglePageView } from "@/components/shell/SinglePageView";
import { ConceptStatusBadge } from "@/components/shell/StatusBadge";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { formatLocatorLabel } from "@/lib/obsidian";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import {
  ArrowLeftOutlined,
  CheckOutlined,
  EyeInvisibleOutlined,
  FileTextOutlined,
} from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Spin, Tag, theme } from "antd";
import { useEffect, useState } from "react";
import { useDetailTileStyle } from "./CertifiedDetailSections";
import { ConceptBasicsCard } from "./ConceptBasicsCard";
import { KeyPointsCard, PropertiesCard } from "./ConceptEditorCards";
import {
  ChipListEditor,
  type PropertyRow,
  validateAndBuildConceptInput,
} from "./ConceptFormFields";

export interface PendingConceptDetailProps {
  pendingKey: string;
  mode?: "page" | "drawer";
  suggestedTags?: string[];
  onConfirmed: (conceptId: string) => void;
  onRejected: () => void;
  onBackToOrigin?: () => void;
  onOpenDocument: (documentId: string) => void;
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
  const tileStyle = useDetailTileStyle();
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
    setSummary("");
    setKeyPoints([""]);
    setAliases([]);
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

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <Card className="max-w-[420px] text-center">
          <p className="t-14 mb-3" style={{ color: token.colorText }}>
            该待确认概念不存在或已被处理。
          </p>
          <Button size="small" onClick={onRejected}>
            {mode === "drawer" ? "关闭" : "返回概念库"}
          </Button>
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
      <Button
        className={mode === "drawer" ? "" : "w-full"}
        icon={<EyeInvisibleOutlined />}
        onClick={handleReject}
        loading={rejectMutation.isPending}
        disabled={confirmMutation.isPending}
        data-testid="btn-reject-concept"
      >
        {rejectMutation.isPending ? "处理中..." : "忽略"}
      </Button>
    </div>
  );

  const editorSections = (
    <div className="space-y-4" data-testid="pending-concept-detail">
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
            <h1 className="t-18 m-0 truncate font-semibold" style={{ color: token.colorText }}>
              {name || data.name}
            </h1>
            <Tag color="warning" style={{ marginInlineEnd: 0 }}>
              提炼与确认
            </Tag>
          </div>
        </div>
      ) : (
        <div className="t-12" style={{ color: token.colorTextTertiary }}>
          对照左侧原文补齐简介与要点，确认后落盘至概念库。
        </div>
      )}

      {errorMsg ? (
        <div data-testid="pending-form-error">
          <Alert type="error" showIcon title={errorMsg} />
        </div>
      ) : null}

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

      <Card
        size="small"
        title="来源证据"
        extra={
          <span className="t-12" style={{ color: token.colorTextTertiary }}>
            确认后随概念页内嵌落盘
          </span>
        }
      >
        <div className="space-y-2">
          {data.evidence.map((ev, index) => (
            <div
              key={`${ev.document_id}-${ev.locator}-${index}`}
              className="space-y-1.5 p-3"
              style={tileStyle}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  className="t-12 flex items-center gap-2"
                  style={{ color: token.colorTextSecondary }}
                >
                  <FileTextOutlined style={{ color: token.colorTextTertiary }} />
                  <span className="font-mono">{ev.relative_path}</span>
                  <span style={{ color: token.colorTextTertiary }}>
                    {formatLocatorLabel(ev.locator)}
                  </span>
                </div>
                {ev.source_exists && mode === "page" ? (
                  <Button type="text" size="small" onClick={() => onOpenDocument(ev.document_id)}>
                    查看原文文档
                  </Button>
                ) : !ev.source_exists ? (
                  <Tag style={{ marginInlineEnd: 0 }}>原文件已移除</Tag>
                ) : null}
              </div>
              <p className="t-14 m-0" style={{ color: token.colorText }}>
                {ev.excerpt}
              </p>
            </div>
          ))}
        </div>
      </Card>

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
        <SidePanel title="状态与操作">
          <SidePanelSection title="当前状态">
            <div className="flex items-center justify-between">
              <ConceptStatusBadge
                certification="pending"
                formatStatus="valid"
                testId="detail-status-badge"
              />
              <span className="t-12" style={{ color: token.colorTextTertiary }}>
                尚未落盘
              </span>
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
            <p className="t-12 m-0" style={{ color: token.colorTextTertiary }}>
              未落盘前暂不生成本地文件，也无法建立关联关系。补齐简介与核心要点后点「确认并落盘」即可正式收录。
            </p>
          </SidePanelSection>
        </SidePanel>
      }
    >
      {editorSections}
    </SinglePageView>
  );
}
